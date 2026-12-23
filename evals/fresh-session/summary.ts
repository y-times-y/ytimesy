import type { SessionResult } from "./session";

const median = (values: number[]) => {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = sorted.length / 2;
	return sorted.length
		? sorted.length % 2
			? (sorted[Math.floor(middle)] as number)
			: ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2
		: Number.NaN;
};

/** Two-sided exact sign test over the pairs in which only one arm succeeded. */
export function signTest(onlyA: number, onlyB: number) {
	const n = onlyA + onlyB;
	if (!n) return 1;
	let tail = 0;
	let ways = 1;
	for (let k = 0; k <= Math.min(onlyA, onlyB); k++) {
		tail += ways;
		ways = (ways * (n - k)) / (k + 1);
	}
	return Math.min(1, (2 * tail) / 2 ** n);
}

const share = (results: SessionResult[], pass: (r: SessionResult) => boolean) =>
	`${results.filter(pass).length}/${results.length}`;

/** Valid pairs only; every dropped session is listed with its reason. */
export function summarize(results: readonly SessionResult[]) {
	const key = (r: SessionResult) => `${r.scenario}#${r.pair}`;
	const usable = results.filter((r) => r.valid);
	const pairs = [...new Set(usable.map(key))].flatMap((id) => {
		const current = usable.find((r) => key(r) === id && r.arm === "current");
		const fresh = usable.find((r) => key(r) === id && r.arm === "fresh");
		return current && fresh ? [{ current, fresh }] : [];
	});
	const lines: string[] = [];
	const passed = (r: SessionResult) =>
		!!r.grade?.task && r.grade.fact !== false;
	const row = (name: string, group: typeof pairs) => {
		if (!group.length) return;
		const a = group.map((pair) => pair.current);
		const b = group.map((pair) => pair.fresh);
		const onlyA = group.filter(
			(p) => passed(p.current) && !passed(p.fresh),
		).length;
		const onlyB = group.filter(
			(p) => passed(p.fresh) && !passed(p.current),
		).length;
		const number = (pick: (r: SessionResult) => number) =>
			`${Math.round(median(a.map(pick)))} / ${Math.round(median(b.map(pick)))}`;
		const early = (rows: SessionResult[]) =>
			rows.filter((r) => r.grade?.fact !== null);
		const kept = (r: SessionResult) => r.grade?.fact === true;
		lines.push(
			`| ${name} | ${group.length} | ${share(a, passed)} / ${share(b, passed)} | ${onlyA} : ${onlyB} (p=${signTest(onlyA, onlyB).toFixed(3)}) | ${early(a).length ? `${share(early(a), kept)} / ${share(early(b), kept)}` : "-"} | ${number((r) => r.wallMs / 1000)} | ${number((r) => r.calls)} | ${number((r) => (r.tokens.input + r.tokens.compactionInput) / 1000)} | ${number((r) => (r.tokens.input - r.tokens.cached + r.tokens.compactionInput - r.tokens.compactionCached) / 1000)} | ${number((r) => (r.tokens.output + r.tokens.compactionOutput) / 1000)} | ${number((r) => (100 * r.fillers.reduce((sum, value) => sum + value, 0)) / (r.fillers.length || 1))} | ${share(a, (r) => r.searches.length > 0)} / ${share(b, (r) => r.searches.length > 0)} | ${share(a, (r) => r.searches.some((s) => s.found))} / ${share(b, (r) => r.searches.some((s) => s.found))} |`,
		);
	};
	lines.push(
		"Every cell is CURRENT / FRESH; numbers are medians.",
		"",
		"| group | pairs | passed | only CURRENT : only FRESH | early fact kept | wall s | model calls | input k | input not cached k | output k | ordinary work right % | searched | search found it |",
		"|---|---|---|---|---|---|---|---|---|---|---|---|---|",
	);
	for (const source of [
		"person",
		"tool-output",
		"agent-decision",
		"none",
	] as const) {
		const group = pairs.filter((pair) => pair.current.source === source);
		row(`**${source}**`, group);
		for (const id of new Set(group.map((pair) => pair.current.scenario)))
			row(
				id,
				group.filter((pair) => pair.current.scenario === id),
			);
	}
	row("**all**", pairs);
	if (pairs.length) {
		lines.push("", "Paired differences, FRESH minus CURRENT:");
		const difference = (name: string, pick: (r: SessionResult) => number) => {
			const values = pairs
				.map((pair) => pick(pair.fresh) - pick(pair.current))
				.sort((a, b) => a - b);
			lines.push(
				`- ${name}: median ${Math.round(median(values))}, range ${Math.round(values[0] ?? 0)} to ${Math.round(values.at(-1) ?? 0)}, lower in ${values.filter((v) => v < 0).length}/${values.length}`,
			);
		};
		difference("wall seconds", (r) => r.wallMs / 1000);
		difference("model calls", (r) => r.calls);
		difference(
			"input tokens, k",
			(r) => (r.tokens.input + r.tokens.compactionInput) / 1000,
		);
		difference(
			"output tokens, k",
			(r) => (r.tokens.output + r.tokens.compactionOutput) / 1000,
		);
	}
	lines.push("", "Each session (compaction or reset s, history search s):");
	const seconds = (ms: number) => (ms / 1000).toFixed(1);
	for (const r of results) {
		const final = r.searches.filter((search) => search.turn === "final");
		const looked =
			r.source === "none"
				? ""
				: !final.length
					? "; did not look in the final turn"
					: final.some((search) => search.found)
						? "; looked and found it"
						: "; looked and did not find it";
		lines.push(
			`- ${r.scenario} #${r.pair} ${r.arm}: ${r.failure ?? (r.grade?.task && r.grade.fact !== false ? "passed" : `NOT passed (${r.grade?.notes.join("; ")})`)}${looked}; ${r.fills.length} fills ${seconds(r.fills.reduce((sum, fill) => sum + fill.ms, 0))}, ${r.searches.length} searches ${seconds(r.searches.reduce((sum, search) => sum + (search.stepMs ?? 0), 0))} with thinking, ${seconds(r.searches.reduce((sum, search) => sum + (search.ms ?? 0), 0))} without`,
		);
	}
	const dropped = results.filter(
		(r) => !pairs.some((pair) => pair.current === r || pair.fresh === r),
	);
	if (dropped.length)
		lines.push(
			"",
			"Not counted:",
			...dropped.map(
				(r) =>
					`- ${r.scenario} #${r.pair} ${r.arm}: ${r.failure ?? (r.valid ? "the other arm is missing or not valid" : r.grade?.invalid ? r.grade.notes.join("; ") : `window filled ${r.fills.length} times, not enough before the final request`)}`,
			),
		);
	return lines.join("\n");
}
