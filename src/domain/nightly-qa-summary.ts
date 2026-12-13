/**
 * The nightly QA's morning comment (docs/nightly-qa.md): the date in Pacific
 * time, the journey suite's result, the agent's own short summary (or why it
 * did not run) and the draft PRs it opened. Pure: the script reads the files
 * and GitHub (scripts/nightly-qa-summary.ts).
 */

/** Vitest's "Tests  2 failed | 41 passed (43)" line, without the word. */
export function suiteCounts(log: string): string | null {
	const lines = log
		.split("\n")
		.filter((line) => /^\s*Tests\s{2,}\S/.test(line));
	const last = lines.at(-1);
	return last ? last.trim().replace(/^Tests\s+/, "") : null;
}

const MAX_SUMMARY_LINES = 12;

export function nightlyQaComment(input: {
	readonly now: number;
	/** The suite step's outcome: success, failure, cancelled, skipped. */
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
