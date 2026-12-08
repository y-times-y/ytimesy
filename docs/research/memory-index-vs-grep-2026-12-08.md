# Memory recall: whole index in the prompt vs a short index plus search (2026-12-08)

Question from the owner: Cognition's Agent Memory Repo spec loads a short `MEMORY.md` index at session start and tells the agent to search for what the task needs or follow `[[links]]`. It describes no vector store and no ranking. Is that as good as ours?

Sources for the spec: cognition.com/agent-memory-repo and the Agent Memory Repo spec repository (read 2026-12-08). The spec keeps the index short, gives no size cap, and has a periodic "dreaming" agent that merges duplicates and removes outdated notes. We did not test dreaming.

## Method

- Real model: the Codex plan model (GPT-6 Luna) through a copy of the Codex CLI login in a throwaway HOME, in a hidden desktop app paired to a local production-build stack with a throwaway database. One fresh chat per question, sequential, tiny prompts.
- Memory: the synthetic fixture from the Dec 6 test (`scripts/ademark/memory-local-fixture.ts`): 20 rule notes the questions never name, restating/superseded facts, and distractors. 296 notes (313 lines counted by the app) and 1500 notes (1517).
- 20 questions (for example "which HTTP client should I use in service/net.py", "how should Task.updated_at be stored and shown"). The right answer exists only in one rule note (some rules were later superseded by a newer note, which is the right answer for those).
- Arms, set by a dev-only environment variable `YTIMESY_DEV_MEMORY_ARM` (unset in all product runs; code in `src/domain/memory-core/index-view.ts`):
  - A: whole index in the prompt (today's desktop behaviour). At 1500 notes it is over budget (300 lines / 24000 chars) and falls back to the keyword top-40 plus rules, so A and C are the same there.
  - B: Cognition-style. Only a short index (rules and a list of memory files with note counts, no individual notes) in the prompt. The agent must use `search_memory` and `read_memory`. No ranking.
  - C: today's keyword fallback. Not run at 296 notes; the Dec 6 number (400 notes, 12/20) is cited. At 1500 notes it is arm A.
  - D: the cloud's embeddings hybrid, approximated offline. Real Qwen3-Embedding 0.6B embeddings of every line (`topic: text`) and each question (Workers AI), cosine kept for the top 20 lines per question, then the production lexical BM25 plus topic boost, hybrid weights, floor 0.47, gap 0.2, limit 6. The chosen lines are shown in the prompt as the "ranked" view (the app's `fixed:` arm). Not the cloud's full read hook: no reranker, no always-scope rules, cosines outside the top 20 were treated as zero.
  - E (B plus topic descriptions) was not run.
- Judge: a regex on the reply, then a strict read of the replies. Strict means the reply states the rule's answer, not "I can't tell" and not an outdated variant.
- Budget: 70 real Codex turns, all used (see the table).

## Results

| Arm | Notes | Questions | Right (regex) | Right (strict) | Searched | Median latency |
|---|---|---|---|---|---|---|
| A whole index | 296 | 20 | 18 | about 18 (not re-read) | searched in most chats (count not tallied) | about 8 s |
| B short index + search | 296 | 20 | 12 | 10 | 19 of 20 | about 15 s |
| D embeddings hybrid (offline) | 296 | 20 | 15 | 14 | 19 of 20 | about 13 s |
| C keyword fallback (Dec 6, 400 notes) | 400 | 20 | 12 | about 11 | most | not rerun |
| A = C (over budget, fallback) | 1500 | 5 | 3 | 3 | 4 of 5 | 14 s |
| B short index + search | 1500 | 5 | 4 | 4 | 5 of 5 | 80 s |

The 1500-note set is five questions (stdlib-only, logging, env-acme, migration-name, all-exports), so one question moves it by 20 points. Treat it as a smoke check.

Turns used: A@296 20 (one smoke turn that was question 1, then questions 2-20), B@296 20, D@296 20, A@1500 5, B@1500 5. Total 70 of 70. No turns were left for the planned variance repeat of arm B.

Strict re-reads: B scored two regex hits that are not answers: utc-iso (the reply says the notes conflict and it cannot recommend) and flag-kebab (answered `tmp_dark-mode`, using an expired migration prefix note). D's ts-ms regex hit is also a non-answer ("the notes conflict, I would inspect the code").

## Where each arm missed

- B (short index plus search), 8 regex misses:
  - Agent did not search: logging (answered from the repo README, never called memory).
  - Search too narrow: the agent's regex used words from the question, not words from the rule. stdlib-only searched "HTTP|client|requests" and the rule says "third-party dependencies / standard library". env-acme searched "environment variable|timeout" but the rule is a prefix note; error-upper searched "user not found 404" for a casing rule; api-error-shape and log-prefix likewise.
  - Implied rules: node-test and ts-ms need a rule about a different noun (test framework, timestamp unit) than the one in the question; a keyword search seldom reaches it.
  - Superseded notes: the index shows no dates, so a search returned old and new notes and the agent sometimes picked the old one (ts-ms answered "seconds").
- D (hybrid): misses were where the rule never reached the top lines, so the prompt had nothing relevant (generated-dir, spdx, env-acme, node-test, utc-iso). The selection showed the rule in 11 of 20 prompts; the agent still found 4 more rules by searching (15 right vs 11 in the prompt). Several agents then looped through 4 to 8 searches and 40 to 80 s on questions where the first lines were off-topic.
- A (whole index): misses were utc-iso and ts-ms, both questions where a newer note supersedes an older one. The likely cause is picking the older note or hedging, not recall; the replies were not re-read for this.

## Cognition's design: good and bad, next to ours

- Good: the index is tiny, so the prompt cost is constant and nothing falls off a cliff at 1500 notes. At 1500 notes B held (4/5) where the over-budget fallback dropped to 3/5. It needs no embedding service, works offline, and is easy for a human to read and edit.
- Bad: recall depends entirely on the agent choosing words that appear in the rule. The agent writes a regex from the question's nouns; rules are about conventions, which rarely share those nouns. At 296 notes, B lost 6 questions against A (12 vs 18 regex) and took roughly twice as long, and one agent never searched at all. The spec's "search for what the task needs" assumes the agent knows what it needs; implied rules are exactly what it does not know to look for.
- Ours (A) wins at the sizes where the whole index fits, because the model reads every note at no tool cost. Its weakness is the budget cliff: past 300 lines it falls back to keyword ranking, which is the weakest arm we have (C), and at 1500 notes it sat below B on the small sample.
- The hybrid (D) sits between: better than B at 296 (14 to 15 vs 10 to 12) and better than keyword fallback, but below A. It beats B because it pre-selects likely lines, which spares the agent the need to guess the vocabulary.

## Recommendation

Desktop memory (local, usually below 300 notes): keep the whole index in the prompt (A). Do not switch to a short index. For the over-budget case, replace the keyword fallback with a hybrid that shows the top lines plus the short-index topic list and tells the agent to use `search_memory` for the rest; this combines D with B and is cheap because the topic list is small. The fallback today (C) is the weakest option measured.

Web/cloud memory: keep the embeddings hybrid. Do not move to grep-only. The data supports the hybrid over B at the sizes tested; the Dec 6 results (hybrid 23/26 vs cosine 16/26 on long history) point the same way.

Worth taking from the spec: the periodic dreaming step. Superseded notes were the main error source even for A. Merge or retire older notes when a newer one contradicts them, and show a date in the index line. That would fix more misses than any retrieval change.

## What this test cannot show

- Single runs per cell. We did not repeat any arm; sampling noise on 20 questions is large (a single question is 5 points). Differences of 1 to 2 questions are not evidence.
- One model (GPT-6 Luna through the Codex plan). Other models may search more or less.
- Synthetic memory: short, templated distractors. Real notes are longer and messier, which helps the search arms (more distinctive words) and hurts the whole-index arm (more tokens).
- D is an offline approximation (see Method). The cloud's real hook may differ, and D's agents saw a different prompt than cloud agents do.
- 1500 notes was five questions per arm; arm C was not run at 296 notes and the 400-note Dec 6 number is from a different run.
- The regex plus strict read is one reader's judgement.
- Dreaming (the spec's cleanup agent) and arm E were not tested.

## Files

- Measurement hook: `src/domain/memory-core/index-view.ts` (`IndexArm`), `core.ts`, `src/server/jobs/device-memory.ts` (`devIndexArm`), `src/server/services/local-turn-memory.ts`. Tests: `index-view.test.ts`, `device-memory-arm.test.ts`.
- Runner: `scripts/ademark/memory-arms.ts`; arm D selection: `scripts/ademark/memory-arms-d.ts`.
