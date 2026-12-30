import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

/**
 * A setting the server reads but no deploy script sends is silently off in
 * production: 56 were missing on the origin in December 2026, and features
 * that worked in development did nothing for people.
 */
const LIST = "tests/settings-not-sent.txt";

const names = (paths: string[], pattern: string) =>
	new Set(
		execFileSync("git", ["grep", "-hoE", pattern, "--", ...paths], {
			encoding: "utf8",
			maxBuffer: 32 * 1024 * 1024,
		})
			.split("\n")
			.map((line) => line.slice(line.indexOf("YTIMESY_")))
			.filter(Boolean),
	);

it("every setting the server reads is sent to production, or listed as not needing it", () => {
	const read = names(
		["src/server", "src/domain", ":!*.test.ts", ":!*.test.tsx"],
		'env(\\.|\\[")YTIMESY_[A-Z0-9_]+',
	);
	const sent = names(
		[
			"scripts/*production*",
			"scripts/*origin*",
			"infra",
			"wrangler*.jsonc",
			".github/workflows/*deploy*",
			":!*.test.ts",
		],
		"YTIMESY_[A-Z0-9_]+",
	);
	const listed = readFileSync(LIST, "utf8")
		.split("\n")
		.filter((line) => line && !line.startsWith("#"));
	const unsent = [...read].filter((name) => !sent.has(name)).sort();
	expect(
		unsent.filter((name) => !listed.includes(name)),
		`Send these to production (scripts/production-settings.ts, infra/), or add them to ${LIST} when their default is what production should use.`,
	).toEqual([]);
	expect(
		listed.filter((name) => !unsent.includes(name)),
		`Sent now, or no longer read: delete from ${LIST}.`,
	).toEqual([]);
});
