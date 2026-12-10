// Calibrates the keyword fallback's floor and gap (MEMORY_KEYWORD_POLICY in
// memory-repo.ts) offline: for each probe, the score of the right line and of
// the best wrong line under keywordScores, on the same probe sets as
// memory-keyword-recall.ts. No network, no model.
//
//   node --import tsx scripts/memory-keyword-calibrate.ts
import { keywordScores } from "../src/domain/memory-ranking";
import {
	MEMORY_KEYWORD_POLICY,
	type MemoryLine,
	memoryLines,
	memoryQueryText,
	selectMemoryMatches,
} from "../src/domain/memory-repo";
import { FRESHNESS, PROBES, seedFiles } from "./memory-eval/long-history";
import {
	DISTRACTOR_LINES,
	RECALL_PROBES,
	RULE_FILES,
	SCENARIOS,
} from "./memory-eval/scenarios";

const SUFFIX =
	"\n\nWork directly in this repository: no plan proposal, child tasks, pull requests or publishing, and no commits to this repository. Stop when the change is done and checked.";

type Probe = {
	id: string;
	query: string;
	right: (entry: MemoryLine) => boolean;
};
function report(set: string, lines: MemoryLine[], probes: Probe[]) {
	console.log(`\n## ${set}`);
	let kept = 0;
	let wrong = 0;
	let reachable = 0;
	for (const probe of probes) {
		const scores = keywordScores(lines, probe.query);
		const rightScores = lines
			.filter(probe.right)
			.map((entry) => scores.get(entry) ?? 0);
		const best = Math.max(0, ...rightScores);
		const worst = Math.max(
			0,
			...lines.filter((e) => !probe.right(e)).map((e) => scores.get(e) ?? 0),
		);
		const picked = selectMemoryMatches({
			lines,
			scores,
			alreadyShown: () => false,
			today: "2026-12-06",
			query: probe.query,
			policy: MEMORY_KEYWORD_POLICY,
		});
		const right = picked.filter(probe.right).length;
		if (rightScores.length) reachable++;
		if (right) kept++;
		wrong += picked.length - right;
		console.log(
			`${probe.id.slice(0, 28).padEnd(28)} right ${best.toFixed(3)} best-wrong ${worst.toFixed(3)} picked ${picked.length} (right ${right})`,
		);
	}
	console.log(
		`policy floor ${MEMORY_KEYWORD_POLICY.minScore} gap ${MEMORY_KEYWORD_POLICY.gap}: right kept ${kept}/${reachable}, wrong lines picked ${wrong}`,
	);
}

const tagged = [
	...SCENARIOS.map((s) => ({
		path: RULE_FILES[s.id],
		text: s.rule,
		id: s.id,
	})),
	...DISTRACTOR_LINES.map((l) => ({ ...l, id: "distractor" })),
].map(
	(line, index) =>
		({
			...line,
			line: index + 1,
			raw: `- ${line.text}`,
			meta: {},
		}) as MemoryLine & {
			id: string;
		},
);
report(
	"two-chat",
	tagged,
	RECALL_PROBES.map((p) => ({
		id: `${p.scenario}: ${p.query.slice(0, 40).replace(/\n/g, " ")}`,
		query: p.query,
		right: (e) => (e as { id?: string }).id === p.scenario,
	})),
);
const seed = memoryLines(seedFiles()).filter((e) => e.path !== "MEMORY.md");
const all = [...PROBES, ...FRESHNESS.map((pair) => pair.probe)];
report(
	"long-history seed",
	seed,
	all
		.filter((p) => seed.some((e) => p.right.test(e.text)))
		.map((p) => ({
			id: p.id,
			query: memoryQueryText(`${p.prompt}${SUFFIX}`) ?? p.prompt,
			right: (e) => p.right.test(e.text),
		})),
);
