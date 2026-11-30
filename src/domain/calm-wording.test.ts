import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

// Product rule: the app, Y² prompts and wakes, the desktop and emails never say
// the work is "still" going or "taking longer": they name concrete activity or
// a measured stall with a neutral action. Grep-based, over string literals only.
const FORBIDDEN =
	"still (thinking|waiting for the (first|model|response)|working,|working:|working on)|still-working|taking (longer|too long|a while)|longer than (usual|expected)|far longer than|may be stuck|hang tight|bear with";

it("no user-facing string uses escalating wait wording", () => {
	let hits = "";
	try {
		hits = execFileSync(
			"grep",
			[
				"-rniE",
				FORBIDDEN,
				"src",
				"--include=*.ts",
				"--include=*.tsx",
				"--exclude=*.test.ts",
				"--exclude=*.test.tsx",
				"--exclude=calm-wording.test.ts",
			],
			{ encoding: "utf8" },
		);
	} catch (error) {
		if ((error as { status?: number }).status !== 1) throw error;
	}
	const strings = hits
		.split("\n")
		.filter(Boolean)
		.filter((line) => !/^[^:]+:\d+:\s*(\/\/|\*|\/\*)/.test(line));
	expect(strings).toEqual([]);
});
