import { describe, expect, it } from "vitest";
import { applyApiProgress } from "./api-progress";
import { SessionItemId } from "./ids";
import {
	type PushApprovalRequest,
	pushAnswerLine,
	pushApprovalNotShownMessage,
	pushApprovalOutcome,
	pushApprovalQuestion,
	pushResultNotice,
	REQUEST_PUSH_APPROVAL_TOOL,
} from "./push-approval";
import type { PushApprovalItem, SessionItem } from "./session-item";
import { chatWaitingOn, chatWaitingOnLabel } from "./sidebar-chats";
import { groupTimelineRows } from "./timeline-activity";

const request: PushApprovalRequest = {
	requestId: "5b3c9a40-0b5e-4d3a-9a51-2f7d6f1e8c11",
	repo: "acme/app",
	branch: "main",
	commits: 3,
	summary: "Fix the login redirect",
};

function called(output: unknown, failed?: boolean) {
	const started = applyApiProgress([], "turn", {
		type: "tool-call",
		id: "call",
		name: REQUEST_PUSH_APPROVAL_TOOL,
		input: { repo: "acme/app", branch: "main", summary: "Fix" },
	});
	expect(started).toEqual([]);
	return applyApiProgress(started, "turn", {
		type: "tool-result",
		id: "call",
		name: REQUEST_PUSH_APPROVAL_TOOL,
		output,
		...(failed ? { failed } : {}),
	});
}

const user = (id: string, text = id): SessionItem => ({
	kind: "userMessage",
	id: SessionItemId(id),
	text,
});
const card: PushApprovalItem = {
	kind: "pushApproval",
	id: SessionItemId("card"),
	...request,
};

describe("request_push_approval in the transcript", () => {
	it("shows an accepted request as a card, without the requested flag", () => {
		expect(called({ requested: true, ...request })).toEqual([
			{ kind: "pushApproval", id: "turn:call", ...request },
		]);
	});

	it("keeps a refused or failed call a tool call", () => {
		for (const items of [
			called({ requested: false, error: "Push first." }),
			called({ requested: true, ...request }, true),
		])
			expect(items[0]).toEqual(
				expect.objectContaining({
					kind: "dynamicToolCall",
					tool: "request_push_approval",
				}),
			);
	});

	it("says plainly in the chat when no card could be shown", () => {
		const refused = called({ requested: false, error: "Push first." });
		expect(refused).toHaveLength(2);
		expect(refused[1]).toEqual({
			kind: "notice",
			id: "turn:call:not-shown",
			message: expect.stringContaining("Push first."),
		});
		expect(refused[1]).toEqual(
			expect.objectContaining({
				message: expect.stringContaining("nothing was pushed"),
			}),
		);
		const failed = called("the approval request failed", true);
		expect(failed.at(-1)).toEqual(
			expect.objectContaining({
				kind: "notice",
				message: expect.stringContaining("the approval request failed"),
			}),
		);
		// An accepted request is only its card.
		expect(called({ requested: true, ...request })).toHaveLength(1);
	});

	it("words a missing reason without one", () => {
		expect(pushApprovalNotShownMessage(null)).toBe(
			"The agent asked to push to the default branch, but the approval card could not be shown and nothing was pushed.",
		);
	});

	it("asks in one line, counting commits", () => {
		expect(pushApprovalQuestion(request)).toBe(
			"Push 3 commits to main on acme/app?",
		);
		expect(pushApprovalQuestion({ ...request, commits: 1 })).toBe(
			"Push 1 commit to main on acme/app?",
		);
		expect(pushApprovalQuestion({ ...request, commits: null })).toBe(
			"Push these commits to main on acme/app?",
		);
	});

	const notice = (
		answer: "pushed" | "cancelled",
		detail = "",
	): SessionItem => ({
		kind: "notice",
		id: SessionItemId(`push-result:${request.requestId}`),
		message: pushResultNotice(request, { answer, detail }),
		pushResult: { requestId: request.requestId, answer, detail },
	});

	it("reads the answer from the chat's notice, not from messages", () => {
		expect(pushApprovalOutcome([user("a"), card], card.id)).toEqual({
			answer: "pending",
		});
		expect(
			pushApprovalOutcome([user("a"), card, user("b", "push it")], card.id),
		).toEqual({ answer: "pending" });
		expect(
			pushApprovalOutcome(
				[user("a"), card, notice("pushed", "abc1234")],
				card.id,
			),
		).toEqual({ answer: "pushed", detail: "abc1234" });
		expect(
			pushApprovalOutcome([user("a"), card, notice("cancelled")], card.id),
		).toEqual({ answer: "cancelled", detail: "" });
	});

	it("says each answer in one line", () => {
		expect(
			pushAnswerLine("main", { answer: "pushed", detail: "abc1234" }),
		).toBe("Pushed to main (abc1234)");
		expect(pushAnswerLine("main", { answer: "expired", detail: "" })).toBe(
			"Expired. Ask again to push.",
		);
		expect(
			pushAnswerLine("main", {
				answer: "outdated",
				detail: "main has moved; ask the agent to rebase",
			}),
		).toBe("Outdated: main has moved; ask the agent to rebase");
		expect(
			pushResultNotice(request, { answer: "pushed", detail: "abc1234" }),
		).toBe("The user approved the push: abc1234 is now on main on acme/app.");
	});

	it("marks the chat as needing the user until the card's notice arrives", () => {
		const finished: SessionItem = {
			kind: "agentMessage",
			id: SessionItemId("final"),
			text: "Done; the push to main waits for approval.",
		};
		expect(chatWaitingOn([user("a"), card, finished], "completed")).toBe(
			"push",
		);
		expect(chatWaitingOn([user("a"), card], "running")).toBe(null);
		expect(
			chatWaitingOn(
				[user("a"), card, finished, notice("cancelled")],
				"completed",
			),
		).toBe(null);
		expect(chatWaitingOnLabel("push")).toBe("Push waits for your approval");
	});

	it("keeps the card in view with its controls, out of the folded work", () => {
		const rows = groupTimelineRows([user("a"), card], "completed");
		expect(rows).toContainEqual({ kind: "item", item: card });
	});
});
