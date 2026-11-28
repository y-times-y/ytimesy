# Message delivery invariants (MSG-)

Scope: messages sent while a chat's turn runs (`agent_peer_inbox` rows with
`queued_send`): queueing, the turn-end drain and the held-send sweep that
take them, merging, restore, Remove and Edit, Send (steer) into a running
turn, and the step that injects and acknowledges inbox rows. SQL lives in
`src/server/adapters/queued-user-messages.ts`,
`src/server/adapters/server-peer-inbox.ts` and `enqueueApiTurn`
(`src/server/adapters/api-turns.ts`); the flows live in
`src/server/services/queued-user-messages.ts` (`deliverQueuedSend`,
`startQueuedUserTurn`, `deliverHeldSendsInChat`).

Evidence is the real SQL on PGlite (`tests/invariants/message-delivery.sql.test.ts`,
the harness of `src/server/adapters/interruption-faults.test.ts`). Each
delivery is driven one statement at a time, in the order the code runs
them. Each witness is the shortest interleaving found by reading the code,
not by an exhaustive search. Run:
`pnpm vitest run tests/invariants/message-delivery.sql.test.ts`.

| ID | Invariant | Assumed in | Status |
|---|---|---|---|
| MSG-01 | A waiting message is delivered (appended to the transcript and sent to the model) at most once. | Claims lapse after `QUEUED_CLAIM_TTL_MS` (60 s) so another delivery retakes them. A replay is caught only by the send's idempotency key (the batch's last message id) and by `alreadySent`, a read taken before the turn is queued | **counterexample** |
| MSG-02 | A waiting message is never lost: a delivery that dies after taking it leaves a claim that lapses and is taken again, and one whose turn cannot start restores it. | `takeNextQueuedUserMessages` claims instead of deleting; `enqueueApiTurn` deletes the rows in the transaction that creates the turn; `restoreQueuedUserMessages` | tested (`interruption-faults.test.ts` (1), (1b)) |
| MSG-03 | Messages are delivered in the order they were queued; a restored batch goes back ahead of everything waiting. | `order by created_at,id`; restore writes `-infinity` and `epoch + n ms` | tested (`interruption-faults.test.ts` (1b), (4)) |
| MSG-04 | A message queued while a turn runs is never stranded once the turn ends. | `queueUserMessageWhileRunning` inserts only under `turn_status='running'` in one statement with the chat row update; the turn's end drains; `chatsWithReleasableHeldSends` is the sweep's backstop | tested (`interruption-faults.test.ts` (3), (10)) |
| MSG-05 | A message can be removed or edited only until a delivery has taken it; after that Remove and Edit report "already delivered". | `removeQueuedUserMessage` doc comment ("Only a message no step has taken yet can be removed"), `updateQueuedUserMessage` ("A step that already took it is left alone") | **counterexample** |
| MSG-06 | While a chat holds a live claim, no other delivery takes any of its messages. | `takeNextQueuedUserMessages` `live` guard (any claim newer than the TTL blocks the whole chat) and `for update skip locked` | tested (`interruption-faults.test.ts` (1)) |
| MSG-07 | A steer (Send on a waiting message while the turn runs) reaches the model once: a step injects it, checkpoints, then acknowledges it; a step that dies before acknowledging re-reads it and deduplicates by the message's timeline id. | `readPeerInbox`, `injectServerPeerMessages`, `acceptPeerInbox` | unverified. Open question: a turn that ends (lease expiry) after a step checkpointed a steer but before `acceptPeerInbox` leaves the row unaccepted. The next drain then takes a message the transcript already holds, `alreadySent` returns early, and the row is never deleted. The likely effect is a message shown as waiting that is retaken every sweep. Not reproduced |
| MSG-08 | The per-chat queue cap is exact. | `QUEUED_MESSAGES_PER_CHAT_LIMIT` (50) | unverified: it does not hold, by design. The doc comment says two simultaneous sends can overshoot by one or two, so it is a bound, not an invariant |
| MSG-09 | Wake notes (`turn-settle-notes.ts`, `turn-queue-wake.ts`, `conversation-progress-wake.ts`) are hints, and losing one never strands a message or a turn. | The minute's admission and delivery sweeps | unverified (read only) |

## Counterexamples

### MSG-01: a stalled delivery answers a message twice

Shortest trace (`MSG-01 counterexample`):

1. A turn ends with "second" and "third" waiting.
2. Delivery A, the held-send sweep (`deliverHeldSendsInChat`, which takes one message), takes "second". Its `alreadySent` check passes (the transcript does not hold it yet), then it stalls before `enqueueApiTurn`.
3. A's claim lapses (60 s). Delivery B, the turn-end drain, takes "second" and "third" together (mergeable). Its key is "third". Its turn runs and completes.
4. A resumes and queues its turn. Its key "second" matches no turn, and the chat is idle, so the turn starts. "second" is in the transcript twice and the model answers it again.

The control test shows the key does catch the replay when both batches end
with the same message. `interruption-faults.test.ts` (1) keys deliveries by
the first message id, where production keys them by the last, so it cannot
see this. Can it happen today? Conditional: delivery A must pause for more
than 60 s plus B's whole turn, exactly between its `alreadySent` read and
its `enqueueApiTurn`. That stretch reads the previous turn's history and the
transcript (megabytes for long chats) and can wait on a saturated pool. A
delivery that dies there does no harm; only one that resumes does. Effect:
the person's message runs twice (repeated work in the workspace, double
usage). Severity: medium, rare. Fix direction (not applied): fence the
delivery's claim. `enqueueApiTurn` would delete the batch's rows only if
they still carry this delivery's `claimedAt`, and refuse the turn otherwise.

### MSG-05: Remove and Edit succeed on a message a delivery already took

Shortest traces (`MSG-05 counterexample` ×2): a delivery takes "second"
(claimed, still shown as waiting). The person presses Remove, or edits the
text, and is told it worked (`true`). The delivery's turn then starts with
the original "second", and the edit is dropped along with the row.
`removeQueuedUserMessage` and `updateQueuedUserMessage` test `not accepted
and queued_send is not null` but not `claimedAt`. Can it happen today? Yes.
The window is the delivery's whole preparation (`deliverQueuedSend` →
`sendComposerMessage`: history reads, attachment checks, the transaction),
usually under a second. It opens exactly when a turn ends, which is when
people tend to edit what they queued. Effect: a message the person removed
is answered anyway, or the uncorrected text runs. Severity: medium (it can
run an action the person withdrew). Fix direction (not applied): add `and
not (q.queued_send ? 'claimedAt')` with a live-claim test to both
statements, so the UI says "already delivered".

## Not covered

- Steer timing inside a step (`queuedMessageSentNow`, `sent_pending` on the heartbeat). Read, not modelled.
- Agent-to-agent peer messages (non-user `agent_peer_inbox` rows) and the Y² crew's mail. CREW covers its wake caps.
- Setup-held sends (`holdUserMessageForSetup`, `releaseHeldUserMessages`), except that MSG-01 starts from the sweep that delivers them.
