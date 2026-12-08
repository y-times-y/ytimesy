// Arm D of the memory recall comparison (docs/research/memory-index-vs-grep-2026-12-08.md):
// the lines the CLOUD's embeddings hybrid would show for each of the 20 questions.
//
//   dump   : write the memory's lines and the 20 embedding queries as JSON, to be
//            embedded (Qwen3-Embedding 0.6B, Workers AI) outside this script.
//   select : read the cosine similarities back (top lines per question), score them
//            with the production hybrid (lexical BM25 + topic-file boost), pick the
//            lines as the cloud's read hook does (floor, gap, limit, always rules),
//            and write the map the app's `fixed:` measurement arm reads.
//
//   node --import tsx scripts/ademark/memory-arms-d.ts dump <dir> <size>
//   node --import tsx scripts/ademark/memory-arms-d.ts select <dir> <size>
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	HYBRID_WEIGHTS,
	hybridScores,
	keywordScores,
} from "../../src/domain/memory-ranking";
import {
	MEMORY_MATCH_GAP,
	MEMORY_MATCH_LIMIT,
	MEMORY_MATCH_MIN_SCORE,
	type MemoryLine,
	memoryEmbeddingQuery,
	memoryLineEmbeddingText,
	memoryLines,
	memoryToday,
} from "../../src/domain/memory-repo";
import { memoryFixture, QUESTIONS } from "./memory-local-fixture";

const [mode, dir, sizeText] = process.argv.slice(2);
const size = Number(sizeText);
const project = "acme-app";

function lines(): MemoryLine[] {
	const files = memoryFixture(size, project);
	return memoryLines(files).filter((line) => line.path !== "MEMORY.md");
}
const queryText = (question: string) =>
	`${question} Answer in at most two sentences, from what you already know about this project's conventions.`;

if (mode === "dump") {
	const all = lines();
	writeFileSync(
		join(dir, `lines-${size}.json`),
		JSON.stringify(all.map((line) => memoryLineEmbeddingText(line))),
	);
	writeFileSync(
		join(dir, "queries.json"),
		JSON.stringify(
			QUESTIONS.map((q) => memoryEmbeddingQuery(queryText(q.question))),
		),
	);
	console.log(`lines ${all.length}, queries ${QUESTIONS.length}`);
} else if (mode === "select") {
	const all = lines();
	// sims.json: for each question, [[lineIndex, cosine], ...] (the top lines by cosine).
	const sims = JSON.parse(readFileSync(join(dir, "sims.json"), "utf8")) as [
		number,
		number,
	][][];
	const chosen: Record<string, string[]> = {};
	const report: Record<string, unknown>[] = [];
	QUESTIONS.forEach((q, index) => {
		const similarity = new Map<MemoryLine, number>();
		for (const [i, cosine] of sims[index] ?? []) {
			const line = all[i];
			if (line) similarity.set(line, cosine);
		}
		const lexical = keywordScores(all, queryText(q.question));
		const scores = hybridScores(all, similarity, lexical, HYBRID_WEIGHTS);
		const ranked = [...all]
			.map((line) => ({ line, score: scores.get(line) ?? 0 }))
			.sort((a, b) => b.score - a.score);
		const best = ranked[0]?.score ?? 0;
		const kept = ranked
			.filter(
				({ score }) =>
					score >= MEMORY_MATCH_MIN_SCORE && score >= best - MEMORY_MATCH_GAP,
			)
			.slice(0, MEMORY_MATCH_LIMIT);
		chosen[q.question] = kept.map(({ line }) => line.text);
		const ruleRank = ranked.findIndex(({ line }) => line.text === q.note);
		report.push({
			id: q.id,
			kept: kept.length,
			ruleKept: kept.some(({ line }) => line.text === q.note),
			ruleRank: ruleRank + 1,
			ruleScore: ranked[ruleRank]?.score ?? null,
			best,
		});
	});
	writeFileSync(
		join(dir, `fixed-${size}.json`),
		JSON.stringify(chosen, null, 2),
	);
	console.log(JSON.stringify(report));
	console.log(
		`rules kept by recall: ${report.filter((r) => r.ruleKept).length}/${QUESTIONS.length} (today ${memoryToday()})`,
	);
}
