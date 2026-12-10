import { expect, it } from "vitest";
import { turnCommitsWorkspace } from "./agent-tool-workspace";

const idle = {
	agentRole: false,
	changedWorkspace: false,
	yAgent: false,
	startedHelpers: false,
};

it("an answer-only turn commits nothing", () => {
	expect(turnCommitsWorkspace({ ...idle })).toBe(false);
});

it("a turn that set git up in the person's folder goes through the commit, so the one-line notice is said even with no file changed", () => {
	expect(
		turnCommitsWorkspace({ ...idle, gitSetupNotice: "I set git up here." }),
	).toBe(true);
});

it("a changing turn, Y and a lead with helpers commit; a subagent never does", () => {
	expect(turnCommitsWorkspace({ ...idle, changedWorkspace: true })).toBe(true);
	expect(turnCommitsWorkspace({ ...idle, yAgent: true })).toBe(true);
	expect(turnCommitsWorkspace({ ...idle, startedHelpers: true })).toBe(true);
	expect(
		turnCommitsWorkspace({
			...idle,
			agentRole: true,
			changedWorkspace: true,
			gitSetupNotice: "x",
		}),
	).toBe(false);
});
