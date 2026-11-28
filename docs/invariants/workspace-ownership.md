# Workspace machine invariants (VM-)

Scope: which Freestyle VM a chat's turns, terminal and Desktop use
(`agent_session.provider_ref`), how a failing VM is replaced or recovered
(`executeSessionMachinePlan` in `src/server/services/agent-session-machine.ts`),
and what deletes VMs (`src/server/adapters/freestyle/storage-retention.ts`,
archive expiry). No VM was created, started or deleted for this audit.

Run: `pnpm vitest run tests/invariants/workspace-*.test.ts`.

| ID | Invariant | Assumed in | Status |
|---|---|---|---|
| VM-01 | Two binders replacing the same unstartable VM leave the chat with one machine, and both end up working on it. | `swapAgentSessionProviderRef` compare-and-swap; the loser throws and binds again | model-checked (`workspace-swap-model.test.ts`); the database half is tested (`swap-provider-ref.test.ts`) |
| VM-02 | Whatever paths concurrent binders take, every binder ends up working on the machine the chat names. | Replace-unstartable uses compare-and-swap, but recover-read-only, recover-checkpoint, boot-fresh and copy-snapshot write `provider_ref` blindly (`saveAgentSessionProviderRef`) | **counterexample** |
| VM-03 | A copy is keyed by its slug, so a binder that crashed after creating it finds the same VM on retry instead of creating a second one. | `copyAgentSessionFromTemplate` with `agentSessionMachineSlug` / `replacementSessionSlug` | unverified: it relies on Freestyle treating a repeated slug as the same VM |
| VM-04 | A replaced VM is never destroyed by the replacement, since it may hold unpushed work. | `executeSessionMachinePlan` ("the old VM, which may hold unpushed work, never is"); only the losing copy is destroyed | unverified (read: no destroy of `plan.providerRef` on any path) |
| VM-05 | Storage retention never deletes a VM that is running or whose chat has a queued or running turn. | `docs/workspace-retention.md` ("Never … running machines"); `idleChatMachineIds` (`turn_status not in ('running','queued')`), `sweepStorage` (`vm.state === "running"` skip) | **counterexample** |
| VM-06 | Retention deletes a chat's VM only when the chat can be recovered without it (archived, or a checkpoint taken on that VM after the chat's last change). | `idleChatMachineIds` (`session_checkpoint.created_at >= s.updated_at`, `executor_id = provider_ref`) | unverified. It rests on `agent_session.updated_at` moving on every change worth keeping, and work written on the VM without a chat write (a background command) does not move it |
| VM-07 | Snapshot-and-delete recycling is off. | Decision 2026-11-11 (`docs/workspace-retention.md`) | enforced by construction in the sense that nothing calls `recycleWorkspace` (searched: no caller outside its own module) |

## Counterexamples

### VM-02: a blind recovery write after a won swap

Shortest trace (`workspace-swap-model.test.ts`):

1. A turn reads the chat's machine `vm-0`, finds it unstartable, and makes copy `vm-0-gen2`.
2. The Desktop tab (`workspace-desktop.ts`, bound through the same `bindAgentSessionMachine`) reads `vm-0`. Its start fails as gone (404).
3. The turn swaps `vm-0 → vm-0-gen2` and wins.
4. The Desktop makes `vm-0-copy` and saves it blindly. The chat now names `vm-0-copy`, while the turn keeps working on `vm-0-gen2`.

Can it happen today? Conditional. The two binders must classify the same
VM's failure differently in the same seconds, for example a VM that
retention deletes (VM-05) while its start is retried. Two binders of one
chat at once do occur: a turn and the Desktop or terminal. Effect: the
turn's edits land on a machine the chat no longer names, so the next turn
does not see them. Nothing deletes the orphan copy either, because
retention only lists VMs some chat names. Severity: medium, rare. Fix
direction (not applied): make every write to `provider_ref` a
compare-and-swap from the value the binder read.

### VM-05: retention deletes a machine the person just woke

Shortest traces (`workspace-retention-race.test.ts`, the real `sweepStorage`
with a fake provider and database):

1. The sweep lists the provider's VMs (`vm-a` paused, idle 8 days).
2. It reads the idle chats (no queued or running turn on `vm-a`).
3. The person sends a message in that chat: a turn is queued and `vm-a` resumes.
4. The sweep checks `vm.state` from its listing taken in step 1 ("paused") and deletes `vm-a`.

The listing comes before the database read, and the deletes run one after
another. Every delete therefore widens the window for every later VM in the
run (second test). Can it happen today? Yes: `storage-retention` runs in
the `infrastructure` maintenance job, and any chat idle for 7 days that is
reopened while a sweep is running qualifies. Effect: the person's first turn
in a week fails mid-way, and edits made since the checkpoint are lost. The
next message recovers from the checkpoint. Severity: high impact, low
probability. Fix direction (not applied): re-read the chat (no
queued/running turn, `updated_at` unchanged) and the VM's state immediately
before each delete, or fence wakes with the retention phase as
`recycleWorkspace` once did.

## Not covered

- Archive expiry (`releaseArchivedMachines`) and stale build deletion. Read only.
- Writer-fork release and refork (`reforkReleasedWriter`, `teardownSubagentForks`).
- Freestyle's own 90-day deletion of VMs that never run.
- Retained-workspace restore (`restoreRetainedWorkspace`, compare-and-swap at `workspace-retention.ts:670`). Read, not modelled.
