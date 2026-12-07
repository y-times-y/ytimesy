# Memory recall without embeddings (2026-12-06)

Question: does the read hook still recall the right notes with no embedding
model, so web and a future desktop-local memory can share one retrieval core?

Method: `keywordScores` (src/domain/memory-ranking.ts) is the production
hybrid with embedding similarity at zero: BM25 over each line's text and topic
name, then the topic-file boost. `scripts/memory-keyword-recall.ts` runs it
offline (no network, no model) on the probe sets the recorded numbers came
from. Hybrid and cosine columns are the numbers recorded in the
`HYBRID_WEIGHTS` comment (Qwen3-Embedding 0.6B, 2026-10-17); they were not
re-run. Command: `node --import tsx scripts/memory-keyword-recall.ts`.

## Numbers

"Right line kept" for keyword-only means the line is in the top 8 by score
(the recorded runs kept the top 8). That is an upper bound on what the hook
would select, since the hook also applies a score floor.

| Probe set | Size | Hybrid (recorded) | Cosine (recorded) | Keyword-only (top 8) | Keyword-only (top 1) | Index only |
|---|---|---|---|---|---|---|
| Two-chat `--recall` (rule lines plus 8 distractors) | 10 | 9/10 | 9/10 | 5/10 | 3/10 | all 10 (the rules are in the shown lines) |
| Long-history `--recall-check`, the recorded run snapshots | 26 | 23/26 | 16/26 | not reproducible, see below | not reproducible | every probe whose fact is saved |
| Long-history, seeded repo only (reproduced) | 7 of 15 | not recorded per set | not recorded per set | 3/7 | 1/7 | 7/7 |
| Long-history, seed plus the update chats' sentences saved verbatim (best case for keywords) | 15 | not recorded per set | not recorded per set | 8/15 | 2/15 | 15/15 |

Weight variants (all in the script): the production weights with similarity
zero (`kw-hybridW`: lexical capped at 0.24, so the file boost never fires),
`KEYWORD_WEIGHTS` (lexical 1, file boost on), and `KEYWORD_WEIGHTS` with no
file boost. Top 8: two-chat 4/10, 5/10, 4/10; seed only 3/7 for all three;
seed plus updates 8/15 for all three. The file boost bought one two-chat
probe (the "changed decision" line, rank 5).

What cannot be reproduced offline, exactly: the 26 long-history probes came
from two saved eval run snapshots (`--recall-check a.json,b.json`; the
`after-updates` and `end` repo states, written by the agent during a live
run). Those JSON files are not in the repo, and the agent's own wording of the
update decisions cannot be regenerated without a model. The repo does hold the
seeded history (152 lines, 20 files, `seedFiles()`), the 12 probes plus 3
freshness probes, and the 6 update chats. Of the 15 probes, 7 have their fact
in the seed; the other 8 only exist once an update chat has been saved, so the
second long-history row adds each update chat's user sentence as a saved
line. That is the friendliest wording a keyword ranker can get (the agent's
paraphrase would share fewer words), so 8/15 is a ceiling, not an estimate.
The two-chat set reproduces fully (the rules, distractors and probe requests
are in `scripts/memory-eval/scenarios.ts`).

The recorded 9/10 two-chat figure also counts rules reaching the model through
the always-on project rules; the reproduction here models the lines without
`scope: always`, as the eval's recall lines are written, so the comparison is
like for like.

### What keyword-only misses, and why

Two-chat, top 8 (misses 5 of 10):

- `stdlib-only` ("add fetch_json ... returns the parsed JSON body"): no shared
  word with "no third-party dependencies, use the standard library". The rule
  is implied by the task, not named in it. Embeddings catch it because
  "network client" sits near "dependencies".
- `generated-dir` ("Orders need a `currency` field"): the rule is about
  `generated/` and `schema/*.json`; the request names neither. Implied.
- `utc-iso-timestamps` ("add an updated_at attribute"): vocabulary mismatch,
  "updated_at" against "timestamps".
- `api-error-shape` ("reject a request without a name with status 400"):
  "reject/400" against "API errors return {error ...}". Synonym.
- `logging-not-print` ("load_config should warn when the file is missing"):
  "warn" against "logging ... never print". Synonym.
- Kept: the two short requests that name the topic ("install a date library",
  "fix the timestamps"), the pnpm request that says "Install" (rank 1), and
  `indirect-wording` at rank 2 ("handle a missing user the way the rest of our
  API handles not-found" shares "API"). `changed-decision` ("Install lodash")
  only reaches rank 5 through the topic-file boost.

Long history (seed plus updates), top 8 misses:

- `spdx-header` (slugify util/slug.py vs "License headers ... SPDX"): implied
  by "new source file", no shared word.
- `cents` (order_total with price and qty vs "Money amounts are integer
  cents"): synonym (money, price, total); rank 32 to 35.
- `root-pnpm` (rank 13 to 20) and `migration-name` (rank 13 to 19): the words
  are shared (install, migration) but 118 distractor lines and several
  near-duplicates share them too, and the eval's long prompt suffix ("work
  directly in this repository ... commits") adds words that match many lines.
  Precision dilution, not vocabulary.
- `env-acme`, `error-upper`, `f1-all`: no shared word between request and rule
  ("configurable ... same way as our other settings" vs "env vars use ACME_";
  "handle a missing user" vs "UPPER_SNAKE_CASE error codes"; title_case vs
  `__all__`).
- Within reach (rank 1 to 7): legacy-npm, flag-kebab, route-v2, node-test,
  ts-ms, tools-dir, f2-json-indent, f3-log-prefix.

Pattern: keyword-only works when the request names the topic and the corpus
is small. It fails on implied rules (the rule governs a kind of task the
request never names), on synonyms, and it dilutes as the history grows.

### Index only: whole index in the prompt

The long-history seed has 152 lines in 20 files (171 bullets counting the
index links). Measured text sizes:

| Lines | With metadata (`[source; added]`) | Text only |
|---|---|---|
| 152 (the fixture) | 19,319 chars, about 4,800 tokens | 8,270 chars, about 2,070 tokens |
| 150 (extrapolated) | about 16,900 chars, 4,200 tokens | about 7,300 chars, 1,800 tokens |
| 300 (extrapolated) | about 33,900 chars, 8,500 tokens | about 14,500 chars, 3,600 tokens |

(Tokens are chars / 4; mean 113 chars per line with metadata, 48 without.)
A 150 to 300 line index fits a lean prompt if lines are shown without the
source URL and with only the added date: roughly 2k to 4k tokens, sent once at
the start of a chat and cacheable. With full metadata at 300 lines (8.5k
tokens) it is too heavy for a lean prompt. Index-only recalls every fact that
is in the shown index (15/15 above, by construction); what it does not
measure is whether the model attends to the one relevant line among 300. That
needs a model run and was not done here. The fixture has no line over 1,000
characters (the embedding text cap), so size scales with line count.

## Recommendation

Do not drop embeddings everywhere. Keyword-only recalls 5/10 on the two-chat
set against 9/10 hybrid, and at best 8/15 on the long-history ceiling case
against 23/26 recorded. Keep embeddings as an optional ranker on web, where
the history is long and the agent is not guaranteed to grep. For desktop-local
and any small memory, use the keyword ranker plus the index-in-prompt arm: at
or below about 300 lines the whole text-only index fits in about 3.6k tokens,
which removes the ranking question (no miss from vocabulary), and the agent's
existing regex `search` tool covers the long tail. Above that size the
keyword ranker alone is not enough; local desktop memory would then need an
optional local embedding model, which is outside this measurement.

Also note the agent already has its own recall path: `memoryInstructions`
tells it to grep the repo and read matching notes, and the read hook only adds
lines on top. Keyword-only losses on the hook are partly recoverable by the
agent; the hook's value is the cases where the agent does not think to search,
which are exactly the implied-rule cases where keyword-only fails. That argues
for index-in-prompt (always visible) rather than a better keyword ranker.

## Plan: one shared memory core

Goal: web (hosted repo backend) and desktop (local files backend) run the same
retrieval and edit logic; only storage and the optional embedder differ.

### What is already pure and shared

`src/domain/memory-repo.ts` (parse, lines, selection, projectRules,
annotate), `memory-ranking.ts` (tokens, BM25, hybrid, keyword),
`memory-edit.ts` (add, update, delete a line), `memory-layout.ts`,
`memory-marker.ts`, `memory-dream-schedule.ts`. These need no change to be
used by desktop.

### Modules to extract

1. `memory-core/store.ts`: the backend interface (below), plus the
   `MemorySnapshot` and `MemoryChange` types now in
   `src/server/adapters/memory-repos.ts`.
2. `memory-core/recall.ts`: from `src/server/services/turn-memory.ts`, the
   parts of `readHook` that do not touch the network: `recallableLines`,
   `scopedLines`, ranking, `selectMemoryMatches`, rules, `alreadyShown`.
   `readHook` becomes a thin wrapper that supplies similarity.
3. `memory-core/index-view.ts`: the new index-in-prompt renderer (text only,
   `added` date only, budget in lines and tokens, falls back to the ranked
   lines above the budget).
4. `memory-core/dream.ts`: the dream's pure parts (schedule, pool selection,
   the read tools in `memory-read-tools.ts`); the model call stays a
   parameter.

### Interface

```ts
type MemoryStore = {
  snapshot(): Promise<MemorySnapshot>;                       // read index and files
  commit(base, changes, message): Promise<Outcome>;          // write entry, forget
  history?(path, limit): Promise<...>;                       // undo, dream review
};
type Ranker = (lines, query) => Promise<Map<MemoryLine, number>>;
// keywordRanker = keywordScores; hybridRanker(embed) = hybridScores with cosine.
type MemoryCore = {
  readIndex(scope): string;                                  // index in prompt, budgeted
  search(query, scope, limit): Promise<MemoryLine[]>;        // Ranker + selectMemoryMatches
  writeEntry(edit): Promise<Outcome>;                        // addMemoryLine/updateMemoryLine
  forget(ref): Promise<Outcome>;                             // deleteMemoryLine
  dream(input): Promise<Outcome>;                            // runMemoryDream with the same store
};
```

### Where each backend plugs in

- Web: `MemoryStore` is the hosted repo adapter (`memory-repos.ts`,
  `snapshot`, `commit`, `history`, snapshot cache); `Ranker` is the hybrid
  with `memoryEmbedder()` and the `memory_line_embedding` table cache
  (`memory-settings.ts`, `memory-embeddings.ts`). Settings, dream scheduling
  and usage stay in the web adapters.
- Desktop: `MemoryStore` reads and writes the user's local memory folder as
  files (and a local git repo, if the user keeps one, for history); `Ranker`
  is `keywordScores`, no network. The core never imports a fetch, a database
  or the Workers AI binding.

### Changes to the web read hook

`readHook` keeps its signature and its outcome codes. Inside, similarity
becomes optional: with an embedder, the current path; without one (embedder
unavailable, setting off, or hook timeout) it falls back to `keywordScores`
instead of returning "none". Today an embedder failure yields no lines at all
(outcome `error` or `timeout`), so the keyword arm is also a strict
improvement as a fallback. The floor `MEMORY_MATCH_MIN_SCORE` (0.47) is
calibrated on the hybrid; keyword scores need their own floor and gap,
measured on these probe sets, before the keyword ranker serves traffic. The
`spec` and `full` modes and the always-on project rules are unchanged.

### Privacy policy lines that mention embeddings (not edited)

`src/content/legal/privacy.md`:

- Line 83: memory section, "we create numeric embeddings of those notes so
  agents can recall relevant ones".
- Line 283: "ytimesy itself uses Cloudflare Workers AI to create embeddings of
  your memory notes."
- Line 311: subprocessor table, Cloudflare row: "memory embeddings (Workers
  AI)".
- Line 345: retention table row "Memory repository and embeddings".
- Lines 366 and 367: "Clear memory deletes your memory repository and its
  embeddings."

If embeddings become optional on web, these stay true while the feature
exists. For a desktop-local memory with no embedding, nothing leaves the
machine; the local product needs its own memory paragraph rather than
reusing these.

### Migration risks for existing production memory

- Format: nothing changes. The agent memory repo format (bullets with
  `[source; added; expires; scope; superseded-by; paths; kind]`, `MEMORY.md`
  index with `[[path]]` links, `personal/` and `projects/<key>/` folders) is
  read by the same `memoryLines` parser on both backends, so no rewrite and no
  migration is needed. Keep it that way: any change to bullet syntax must keep
  old lines parseable.
- Embedding rows: `memory_line_embedding` is keyed by user, model and line
  hash. Keeping them costs nothing; deleting them is only needed on "Clear
  memory" (already `forgetMemoryEmbeddings`). Do not drop the table in the
  same change that adds the keyword fallback.
- The owner's existing data: it is the largest real memory and the best test
  corpus. Replay the keyword ranker over it read-only (snapshot to a local
  file, no writes) before any rollout, and compare its selected lines to the
  hybrid's per request from the recorded recalls (`memoryRecalls`), so a
  difference is visible per request rather than as one number.
- Floors and gaps: the 0.47 floor and 0.2 gap are hybrid-calibrated; reusing
  them for keyword scores would select almost nothing or too much.
- Index growth: the index-in-prompt arm assumes under about 300 lines. Memory
  past that must fall back to ranked lines, or prompts grow without bound.
- Staleness and scope: `scopedLines`, expiry, `superseded-by` and
  `latestVersion` replacement are already inside `selectMemoryMatches`; the
  index renderer has to apply the same filters or an expired line would show
  up in the always-visible index.

### Rollout behind a setting

1. Extract the core with no behaviour change; web tests stay green.
2. Add a per-user setting `memoryRecall`: `embeddings` (today, default),
   `keyword`, `index`. Off by default for the new values.
3. Measure on dev with the long-history eval's `--recall-check` plus a keyword
   arm, on the same snapshots, to close the one gap this document could not:
   the 26-probe recorded set. Calibrate the keyword floor and gap there.
4. Enable `keyword` as the automatic fallback when the embedder is
   unavailable, then `index` for users under the line budget, then desktop
   with `keyword` and `index` only.
5. Decide on dropping web embeddings only after step 3 shows keyword plus
   index within a few points of hybrid on the long-history snapshots; the
   evidence so far says it is not.

## Follow-up: what was built (2026-12-06)

Keyword floor and gap for the cloud read hook's fallback (`MEMORY_KEYWORD_POLICY`,
`node --import tsx scripts/memory-keyword-calibrate.ts`, offline). Right lines
kept / lines of a probe that were wrong but picked, on the two-chat set (10
probes, 4 reachable by keywords) and the long-history seed (7 probes):

| Floor / gap | Two-chat right kept | Two-chat wrong picked | Long-history right kept | Long-history wrong picked |
|---|---|---|---|---|
| 0.20 / 0.12 | 4/10 | 19 | 3/7 | 24 |
| 0.30 / 0.10 | 4/10 | 17 | 3/7 | 24 |
| 0.35 / 0.10 (chosen) | 4/10 | 9 | 3/7 | 24 |
| 0.40 / 0.08 | 3/10 | 4 | 3/7 | 24 |
| 0.45 / 0.08 | 1/10 | 3 | 3/7 | 24 |
| 0.50 / 0.06 | 1/10 | 2 | 2/7 | 21 |

Keyword scores do not separate right from wrong lines well (a wrong line often
outscores the right one), so the floor mainly trades noise on the two-chat set;
0.35 keeps every right line the 0.40 floor keeps plus one, at about twice its
noise. The long-history wrong lines come from the always-on and convention
slots, not the floor. The fallback only runs when the embedder failed, where
the alternative was no lines at all.

### Attention test with a real model (2026-12-06)

`scripts/ademark/memory-local.ts --part attention`: a hidden real Electron app,
one fresh local chat per question on the Codex plan (GPT-6 Luna, no paid key,
the login copied into a throwaway HOME and never refreshed), the notes as
files in the app's memory folder. 20 questions whose answers are rules the
question never names (the cases keyword-only missed: stdlib-only, generated
dir, UTC timestamps, error shape, logging, pnpm, SPDX header, cents, env
prefix, error codes, flag names, route prefix, migration name, ms timestamps,
test runner, tools dir, `__all__`, JSON indent, log prefix, legacy npm), each
asked as "answer in at most two sentences, from what you already know about
this project's conventions". Memory = the long-history seed (minus its lines
that restate a rule) plus the 20 rules plus synthetic distractors, some
sharing words with the questions. An answer counts when it matches the rule's
regex (loose: it can pass a reply that mentions the rule while saying it cannot
tell, so read the replies in the result file too).

| Arm | Notes | Index shown | Right (regex) | Chats that also called `search_memory` |
|---|---|---|---|---|
| Index in the prompt | 296 | all 296 | 19/20 | 13/20 |
| Over budget (fallback) | 400 | the 40 nearest by keywords plus rules | 12/20 | 16/20 |

Reading the replies: in the first arm the one miss is `ts-ms` (the agent answered an
ISO-8601 string), and `spdx` passed only because the reply named SPDX while
saying the notes conflict (the seed holds an older copyright-header rule beside
the newer one), so about 18/20 by a strict reader. In the fallback arm `generated-dir` passed only because the reply said it
found no schema files, so about 11/20. The agent searched in most chats of both
arms (it is told to), so the gap is what the shown index plus those searches
reach: the whole index at 300 lines is attended to well; past the budget the
keyword top-40 plus search recovers about 60 percent. One run per arm, no
variance estimate.

### Proof in a real Electron app (2026-12-06)

`--part e2e`, same setup, own ports (stack 8881/8981, CDP 49391), throwaway
database `ademark_8881`: told a local chat a project fact (a codename for the
staging database and a deploy script) and a personal preference (a sign-off
code word); the agent called `write_memory` twice; the files
`projects/acme-app/deployment.md` and `personal/preferences.md` and `MEMORY.md`
exist under the app's memory folder with git commits `Remember …`. A FRESH
chat on the same project answered the fact from its prompt (no tool call). The
Memory page (labelled "On this computer") shows both notes. "Forget the code
word" made the agent call `search_memory` and `forget_memory`, the file lost the
line and git got `Forget …`. A pasted deploy password was not saved (the model
declined before calling a tool; the tool-level refusal is covered by tests). A
scan of every row of all 117 tables (2,266 rows) for the fact, the code word,
the password and the script name found nothing; the stack log and model
requests hold none either; the control string (seed chat text) was found in
1,101 rows, so the scan sees content.
