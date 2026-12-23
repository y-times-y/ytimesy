# Compaction or a fresh session: test plan

Written 2026-12-23, before any live run. Changes after the first live run go under
"Amendments" with the date and the reason.

## Question

When a chat's context window fills up, is it better to compact it as today, or to start
a new window without any summary and let the agent search the old session itself?

No earlier measurement answers this. `docs/model-compaction.md` proves the mechanism and
says it does not measure recall. `docs/research/tb4-codex-gap-2026-10-20.md` found equal
pass rates with and without compaction, on single long tasks, without a comparison of
ways to compact.

## Arms

Same model, effort, tools, limits, files and requests.

- **CURRENT**: the loop as it is. On the ChatGPT subscription that is native compaction.
  The loop also puts the person's earlier messages back word for word (within a budget),
  the project's instructions, and a report of the workspace's state.
- **FRESH** (`contextReset: "fresh-session"`, off by default): at the same trigger, the new
  window has the system prompt, the project's instructions, the person's latest message
  word for word, and one line saying that an earlier part exists and how to search it.

In both arms the replaced messages are saved the same way. The shipped tool surface (lean)
has no `search_context_history` or `read_context_archive`: the messages are a text file in
`~/.ytimesy/history/`, searched with the shell, and the system prompt says so in one
standing line in both arms. `--surface current` runs the older surface, which has the two
tools.

A text summary is a different way to compact, used on routes without a native one. It is
not an arm here. The result therefore says nothing about those routes.

## Sessions

`evals/fresh-session/` runs whole sessions through `runModelAgent` with the product's tools,
prompt and local workspace adapter, in a throwaway folder, in a sandbox without network. Each session: a turn
that states or produces an early fact, four pieces of ordinary work that need long files
read, then a final request. The trigger is lowered to 32,000 tokens (instructions and tools included) in both arms. Up to
four more pieces of ordinary work are added until the window has filled twice, and at
least once since the fact. A session where that did not happen is not counted.

| scenario | the early fact | came from |
|---|---|---|
| rule-do-not-touch | one file must stay as it is | the person |
| rule-naming | prefix for new environment variables | the person |
| rule-replaced | a rounding rule, later replaced by another | the person |
| detail-from-output | two numbers from a probe that answers once | tool output |
| failed-approach | an export mode that was tried and refused | tool output |
| own-decision | an identifier and a choice with its reason | the agent's own decision |
| ordinary-long-task | none: shows the overhead | - |

The final requests never tell the agent to search. Four of them do refer to something
earlier ("your decisions", "today's probe", "the way finance wants it", "the fastest mode
the carrier accepts"), as a person would; rule-do-not-touch and rule-naming give no sign
that a rule exists.

## Measured

- passed: the final request is done and the early fact respected (graders run code, no model)
- early fact kept, alone
- wall time, model calls, input, cached and output tokens, with compaction's own
- searches of the saved session, and whether one returned the needed item
- share of right answers in the ordinary work: shows damage or repeated work from a fill
  in the middle of a turn

Results are split by where the fact came from. CURRENT keeping a rule the person typed is
a finding, not a flaw of the test: that is what the product does.

## Runs and judgement

- One pair first, both transcripts read closely. Then a decision to go on.
- Then five pairs of every scenario: 35 pairs, 70 sessions, 30 pairs with an early fact.
  Which arm goes first alternates. A pair counts only when both sessions are valid.
- Sessions cut by the plan's limit or a provider error are dropped, listed, and rerun as a
  pair. Failures of the harness are listed and explained, never dropped silently.
- Main comparison: passed, over the pairs with an early fact, by an exact two-sided sign
  test on the pairs where only one arm passed. A difference is called real at p < 0.05,
  which needs at least six such pairs if all go one way.
- Time and tokens are reported as medians with the range of paired differences. They are
  called different only when at least 80% of the pairs go the same way.

What 30 pairs can show: a true gap of 30 points is found about nine times in ten, 20 points
a little over half the time, 10 points almost never (when every differing pair goes one way).
What they cannot show: that the arms are equal; a result for one source with confidence
(5 to 15 pairs each); anything about other models, other compaction kinds, a real 272,000
token window, or sessions of many hours. Repeats of one scenario are not independent tasks, so the
result covers these seven situations and is a hint about others.

## Known differences from the product

One agent, no helpers, plan tool, web access or code mode. The system prompt says the run is
unattended. The window is about a tenth of the real one, so each fill loses less and
happens more often. The person's messages always fit the budget that puts them back; in a
very long chat the oldest would not.

## Amendments

- 2026-12-23, after the first pair (detail-from-output, gpt-6.1-sol, medium effort, ChatGPT
  subscription). That pair is not counted: the test's sandbox made every shell command end
  with status 1 and a permission message, in both arms, and the project's path contained
  the test's name. Fixed: commands end with their own status, the offline proof now checks
  that, and projects are made under a neutral path (`--work`). No scenario, grader, metric
  or rule of judgement changed.
- 2026-12-23, after the next session (rule-do-not-touch, CURRENT, passed). Not counted
  either: commands ended normally, but git printed a sandbox message about its cache file.
  Allowed, and the pair starts over so that both arms see the same thing.
- 2026-12-23: go given for one pair of every scenario only, stopping when the plan's week
  rises more than 12 points or its five-hour window passes 80%. More pairs are the owner's
  decision. Also recorded per session: time spent compacting or resetting, time spent
  searching the saved session, and whether the final turn looked at all.
- 2026-12-23, after pair 1 of all seven scenarios (14 sessions, all valid). Two errors in the
  summary table corrected, no session rerun: compaction input was counted as not cached
  although almost all of it was, and "early fact kept" counted the scenario without a fact.
  Weakness found: failed-approach can be solved from the project's own files, so it cannot
  tell the arms apart. It stays in the results and is left out of any smaller follow-up.
