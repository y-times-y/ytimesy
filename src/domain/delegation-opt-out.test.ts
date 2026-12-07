import { expect, it } from "vitest";
import { userForbidsDelegation } from "./delegation-policy";

it("sees a person's plain request not to delegate", () => {
	for (const text of [
		"Add the file. Do not delegate.",
		"don't delegate this to anyone",
		"Please do it yourself",
		"do this yourself, no subagents",
		"without using subagents or helpers",
		"No helpers. Just edit the file.",
		"Never use a subagent for this",
		"do not start any agents",
	])
		expect(userForbidsDelegation(text), text).toBe(true);
});

it("leaves ordinary requests, and talk about subagents as a topic, alone", () => {
	for (const text of [
		"Add a subagent panel to the settings page",
		"Why did the helper fail?",
		"Delegate the parser and the UI to two writers",
		"Fix the delegate pattern in src/events.ts",
		"You can use helpers if it is faster",
		"",
	])
		expect(userForbidsDelegation(text), text).toBe(false);
});
