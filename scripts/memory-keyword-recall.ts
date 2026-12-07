// Offline recall of the read hook's ranking with NO embedding model: the
// keyword-only variant (memory-ranking.ts keywordScores) on the same probe
// sets the recorded hybrid and cosine numbers came from, plus the "whole
// index in the prompt" arm. No network and no model: the hybrid and cosine
// columns are the numbers recorded in memory-ranking.ts (HYBRID_WEIGHTS).
//
//   node --import tsx scripts/memory-keyword-recall.ts
import {
	HYBRID_WEIGHTS,
	hybridScores,
	KEYWORD_WEIGHTS,
	keywordScores,
	lexicalScores,
} from "../src/domain/memory-ranking";
import {
	type MemoryLine,
	memoryLines,
	memoryQueryText,
} from "../src/domain/memory-repo";
import {
	FRESHNESS,
	HISTORY,
	historyStats,
	PROBES,
	seedFiles,
	UPDATES,
} from "./memory-eval/long-history";
import {
	DISTRACTOR_LINES,
	RECALL_PROBES,
	RULE_FILES,
	SCENARIOS,
} from "./memory-eval/scenarios";

// The long-history eval's prompt suffix, which the real query carries.
const PROMPT_SUFFIX =
	"\n\nWork directly in this repository: no plan proposal, child tasks, pull requests or publishing, and no commits to this repository. Stop when the change is done and checked.";

type Scorer = (lines: MemoryLine[], query: string) => Map<MemoryLine, number>;
const ARMS: Record<string, Scorer> = {
	// Literal "similarity = 0" with the production weights: the lexical part is
	// capped at 0.24 and the file boost never reaches its 0.5 threshold.
	"kw-hybridW": (lines, query) =>
		hybridScores(lines, new Map(), lexicalScores(lines, query), HYBRID_WEIGHTS),
	"kw-scaled": (lines, query) => keywordScores(lines, query, KEYWORD_WEIGHTS),
	"kw-nofile": (lines, query) =>
		keywordScores(lines, query, { ...KEYWORD_WEIGHTS, file: 0 }),
};

function rankOf(
	lines: MemoryLine[],
	scores: Map<MemoryLine, number>,
	right: (entry: MemoryLine) => boolean,
) {
	// Ties sort in file order, like the recall-check's stable sort; a zero score is no hit.
	const ranked = [...lines].sort(
		(a, b) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0),
	);
	const index = ranked.findIndex(right);
	return index >= 0 && (scores.get(ranked[index]) ?? 0) > 0 ? index + 1 : 0;
}

type Row = { set: string; id: string; ranks: Record<string, number> };
const rows: Row[] = [];

function measure(
	set: string,
	lines: MemoryLine[],
	probes: { id: string; query: string; right: (e: MemoryLine) => boolean }[],
) {
	for (const probe of probes) {
		const ranks: Record<string, number> = {};
		for (const [name, scorer] of Object.entries(ARMS))
			ranks[name] = rankOf(lines, scorer(lines, probe.query), probe.right);
		rows.push({ set, id: probe.id, ranks });
	}
}

// 1. Two-chat --recall: rules + distractors as lines, probe = the request.
type Tagged = MemoryLine & { id: string };
const twoChatLines = [
	...SCENARIOS.map((scenario) => ({
		path: RULE_FILES[scenario.id],
		text: scenario.rule,
		id: scenario.id,
	})),
	...DISTRACTOR_LINES.map((line) => ({ ...line, id: "distractor" })),
].map(
	(line, index): Tagged => ({
		...line,
		line: index + 1,
		raw: `- ${line.text}`,
		meta: {},
	}),
);
measure(
	"two-chat (--recall)",
	twoChatLines,
	RECALL_PROBES.map((probe) => ({
		id: `${probe.scenario}: ${probe.query.slice(0, 40).replace(/\n/g, " ")}`,
		query: probe.query,
		right: (entry) => (entry as Tagged).id === probe.scenario,
	})),
);

// 2. Long history on the seeded repo (the run snapshots are not in the repo).
const all = [...PROBES, ...FRESHNESS.map((pair) => pair.probe)];
const seed = memoryLines(seedFiles()).filter(
	(entry) => entry.path !== "MEMORY.md",
);
const seedIndex = seedFiles()["MEMORY.md"].split("\n");
const queryOf = (prompt: string) =>
	memoryQueryText(`${prompt}${PROMPT_SUFFIX}`) ?? prompt;
const inTopics = (probe: (typeof all)[number]) =>
	seed.some((entry) => probe.right.test(entry.text));
const inMemoryMd = (probe: (typeof all)[number]) =>
	seedIndex.some((row) => row.startsWith("- ") && probe.right.test(row));
measure(
	"long-history, seed only",
	seed,
	all.filter(inTopics).map((probe) => ({
		id: probe.id,
		query: queryOf(probe.prompt),
		right: (entry) => probe.right.test(entry.text),
	})),
);

// 3. Long history plus the update chats' decisions as saved lines. The real
// run snapshots hold the agent's own wording; the user's sentence verbatim
// is the best case for a keyword ranker, so this is an upper bound.
const updateFile = [...UPDATES, ...FRESHNESS.map((pair) => pair.update)]
	.map(
		(chat) =>
			`- ${chat.prompt.slice(chat.prompt.indexOf(". ") + 2)} [added: 2026-12-01]`,
	)
	.join("\n");
const withUpdates = memoryLines({
	...seedFiles(),
	"updates.md": `# updates\n${updateFile}\n`,
}).filter((entry) => entry.path !== "MEMORY.md");
const inFull = all.filter((probe) =>
	withUpdates.some((entry) => probe.right.test(entry.text)),
);
measure(
	"long-history, seed + update sentences (upper bound)",
	withUpdates,
	inFull.map((probe) => ({
		id: probe.id,
		query: queryOf(probe.prompt),
		right: (entry) => probe.right.test(entry.text),
	})),
);

// ---- report ---------------------------------------------------------------
const names = Object.keys(ARMS);
const sets = [...new Set(rows.map((row) => row.set))];
const out: string[] = [];
for (const set of sets) {
	const mine = rows.filter((row) => row.set === set);
	out.push(`\n## ${set} (${mine.length} probes)`);
	out.push(["probe", ...names].join(" | "));
	for (const row of mine)
		out.push([row.id, ...names.map((n) => row.ranks[n] || "-")].join(" | "));
	for (const k of [1, 5, 8])
		out.push(
			`right line in top ${k}: ${names.map((n) => `${n} ${mine.filter((row) => row.ranks[n] && row.ranks[n] <= k).length}/${mine.length}`).join("; ")}`,
		);
}
console.log(out.join("\n"));

// ---- index-only -----------------------------------------------------------
const bullets = memoryLines(seedFiles());
const raw = bullets.reduce((n, entry) => n + entry.raw.length + 1, 0);
const text = bullets.reduce((n, entry) => n + entry.text.length + 3, 0);
const stats = historyStats(HISTORY);
console.log(
	`\nIndex-only: seed has ${stats.lines} lines in ${stats.files} files (parsed bullets ${bullets.length}); ${raw} chars with metadata (~${Math.round(raw / 4)} tokens), ${text} chars text only (~${Math.round(text / 4)} tokens); mean ${(raw / bullets.length).toFixed(0)} / ${(text / bullets.length).toFixed(0)} chars per line.`,
);
for (const n of [150, 300])
	console.log(
		`  ${n} lines: ~${Math.round((n * raw) / bullets.length)} chars with metadata (~${Math.round((n * raw) / bullets.length / 4)} tokens); ~${Math.round((n * text) / bullets.length)} chars text only (~${Math.round((n * text) / bullets.length / 4)} tokens)`,
	);
console.log(
	`  probes whose fact is in a topic file of the seed: ${all.filter(inTopics).length}/${all.length} (in MEMORY.md itself: ${all.filter(inMemoryMd).length}); with update sentences: ${inFull.length}/${all.length}. Index-only recalls every probe whose fact is anywhere in the shown index.`,
);
