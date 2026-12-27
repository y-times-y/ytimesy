/**
 * The nightly QA's morning comment (docs/nightly-qa.md): the date in Pacific
 * time, the journey suite's result, the agent's own short summary (or why it
 * did not run) and the draft PRs it opened. Pure: the script reads the files
 * and GitHub (scripts/nightly-qa-summary.ts).
 */

/**
 * The groups' "Tests  2 failed | 41 passed (43)" lines added up. A group out of
 * time never prints one, so the comment says how many groups did not finish.
 */
export function suiteCounts(logs: readonly string[]): string | null {
	const totals = new Map<string, number>();
	let unfinished = 0;
	for (const log of logs) {
		const line = log
			.split("\n")
			.findLast((text) => /^\s*Tests\s{2,}\S/.test(text));
		if (!line) unfinished++;
		for (const [, count, word] of line?.matchAll(
			/(\d+) (failed|passed|skipped|todo)/g,
		) ?? [])
			totals.set(word ?? "", (totals.get(word ?? "") ?? 0) + Number(count));
	}
	const sum = [...totals.values()].reduce((a, b) => a + b, 0);
	const parts = ["failed", "passed", "skipped", "todo"]
		.filter((word) => totals.has(word))
		.map((word) => `${totals.get(word)} ${word}`);
	const counts = parts.length ? `${parts.join(" | ")} (${sum})` : null;
	if (!unfinished) return counts;
	const late = `${unfinished} of ${logs.length} groups did not finish`;
	return counts ? `${counts}, ${late}` : late;
}

const MAX_SUMMARY_LINES = 12;

export function nightlyQaComment(input: {
	readonly now: number;
	/** The suite's result: success, failure, cancelled, skipped. */
	readonly suite: string;
	readonly counts: string | null;
	/** The agent step's outcome ("skipped" when it did not start). */
	readonly agent: string;
	/** Why the Claude plan was unavailable, when it was. */
	readonly reason: string;
	readonly summary: string;
	readonly pulls: readonly { number: number; title: string; url: string }[];
	readonly runUrl: string;
}) {
	const when = new Intl.DateTimeFormat("en-US", {
		timeZone: "America/Los_Angeles",
		dateStyle: "medium",
		timeStyle: "short",
	})
		.format(new Date(input.now))
		.replace(/ /g, " ");
	const zone =
		new Intl.DateTimeFormat("en-US", {
			timeZone: "America/Los_Angeles",
			timeZoneName: "short",
		})
			.formatToParts(new Date(input.now))
			.find((part) => part.type === "timeZoneName")?.value ?? "PT";
	const suite =
		input.suite === "success"
			? "passed"
			: input.suite === "failure"
				? "failed"
				: input.suite || "did not run";
	const summary = input.summary
		.trim()
		.split("\n")
		.slice(0, MAX_SUMMARY_LINES)
		.join("\n");
	const agent = input.reason
		? `Agent: did not run (${input.reason}).`
		: summary
			? `Agent:\n\n${summary}`
			: input.agent === "skipped"
				? "Agent: did not run."
				: `Agent: stopped without a summary (${input.agent || "unknown"}).`;
	return [
		`**Nightly QA, ${when} ${zone}**`,
		"",
		`Journeys: ${suite}${input.counts ? ` (${input.counts})` : ""}. [Run](${input.runUrl})`,
		"",
		agent,
		...(input.pulls.length
			? [
					"",
					"New draft PRs:",
					...input.pulls.map((pull) => `- #${pull.number} ${pull.title}`),
				]
			: []),
	].join("\n");
}
