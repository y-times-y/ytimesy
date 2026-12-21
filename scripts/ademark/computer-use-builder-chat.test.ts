import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isProjectYSquared } from "#/domain/project-y-mode";
import { Y_TOOLS } from "#/domain/y-agent";

// The computer-use proof must drive a builder chat: in a project with Y on, every chat is a Y lead
// whose tool list (Y_TOOLS) has no computer_* tool, so the proof turns the project's Y off first.
describe("computer-use proof chat", () => {
	const source = readFileSync(
		new URL("./computer-use-app-proof.ts", import.meta.url),
		"utf8",
	);
	it("a Y lead never has computer tools", () => {
		expect([...Y_TOOLS].some((name) => name.startsWith("computer_"))).toBe(
			false,
		);
	});
	it("a project with Y off has no Y2 and its chats are builders", () => {
		expect(
			isProjectYSquared(
				{ enabled: false, ySquaredId: "c", computers: [] },
				"c",
			),
		).toBe(false);
	});
	it("the proof turns project Y off before any phase and replaces the draft instead of appending", () => {
		expect(source).toContain('"update project set y_enabled=false"');
		expect(source.indexOf("await projectYOff(")).toBeLessThan(
			source.indexOf("// ================= phase a"),
		);
		expect(source).toContain("t.select()");
	});
});
