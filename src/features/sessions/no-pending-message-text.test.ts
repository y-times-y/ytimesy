import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

/**
 * A message the person sent shows as sent, at once. No waiting talk appears
 * on it or around it: failure is the only state it ever shows (and then with
 * one Retry). The files are the ones that draw messages and the composer.
 */
const MESSAGE_UI_FILES = [
	"src/features/sessions/session-timeline.tsx",
	"src/features/sessions/virtual-transcript.tsx",
	"src/features/sessions/session-launcher.tsx",
	"src/features/workspace/workspace-home.tsx",
];
const FORBIDDEN =
	/Sending(…|\.\.\.)|still (thinking|waiting|working)|taking longer/i;

function visibleStrings(source: string) {
	return source
		.split("\n")
		.filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
		.filter((line) => /["'`>]/.test(line));
}

it("no message UI says Sending…, still thinking, still waiting, still working or taking longer", () => {
	for (const file of MESSAGE_UI_FILES) {
		const offending = visibleStrings(readFileSync(file, "utf8")).filter(
			(line) => FORBIDDEN.test(line),
		);
		expect({ file, offending }).toEqual({ file, offending: [] });
	}
});
