import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SessionItemId } from "#/domain/ids";
import type { UserQuestionItem } from "#/domain/session-item";
import { questionActionsState } from "#/domain/user-question";
import { UserQuestionCard } from "./user-question-card";

const item: UserQuestionItem = {
	kind: "userQuestion",
	id: SessionItemId("q1"),
	questions: [
		{
			question: "Deploy 6 ready?",
			header: "Deploy",
			multiSelect: false,
			options: [
				{ label: "Deploy all", description: "One combined deploy" },
				{ label: "Hold", description: "Wait" },
			],
		},
	],
} as never;

const html = (props: Parameters<typeof UserQuestionCard>[0]) =>
	renderToString(<UserQuestionCard {...props} />);
const onAnswer = () => {};

describe("questionActionsState: a running turn does not make the card inert", () => {
	it("is answerable while the turn runs (the answer waits behind it), and says so", () => {
		expect(
			questionActionsState({ busy: false, turnStatus: "running" }),
		).toEqual({
			disabled: false,
			working: true,
		});
	});
	it("is answerable when idle", () => {
		expect(questionActionsState({ busy: false, turnStatus: "idle" })).toEqual({
			disabled: false,
			working: false,
		});
	});
	it("is never locked by another message in flight (only the card's own send, which the card tracks)", () => {
		expect(questionActionsState({ busy: true, turnStatus: "running" })).toEqual(
			{
				disabled: false,
				working: true,
			},
		);
	});
});

describe("the question card says why it cannot be answered", () => {
	it("an open card has enabled choices and no note", () => {
		const out = html({
			item,
			reply: null,
			actions: { disabled: false, onAnswer },
		});
		expect(out).toContain("Deploy all");
		expect(out).not.toMatch(/<fieldset[^>]*disabled/);
		expect(out).not.toContain("user-question-note");
	});
	it("while the agent works the choices stay clickable and the card says the answer waits", () => {
		const out = html({
			item,
			reply: null,
			actions: { disabled: false, working: true, onAnswer },
		});
		expect(out).not.toMatch(/<fieldset[^>]*disabled/);
		expect(out).toContain("user-question-note");
		expect(out).toMatch(/waits|behind|queued/i);
	});
	it("stays clickable while another message is in flight (a typed message does not lock it)", () => {
		const out = html({
			item,
			reply: null,
			actions: { disabled: true, onAnswer },
		});
		expect(out).not.toMatch(/<fieldset[^>]*disabled/);
		expect(out).not.toContain("Sending");
		expect(out).toContain("Deploy all");
	});
	it("shows no reply and stays open when the person typed something else", () => {
		const out = html({ item, reply: null, actions: { onAnswer } });
		expect(out).not.toContain("Answered");
		expect(out).toContain("user-question-send");
	});
	it("shows the answer only once the card's own answer exists", () => {
		const out = html({ item, reply: "Deploy: Hold" });
		expect(out).toContain("Answered");
		expect(out).toContain("Deploy: Hold");
	});
	it("a card with no way to answer here shows its choices disabled and says where to answer", () => {
		const out = html({ item, reply: null });
		expect(out).toContain("Deploy all");
		expect(out).toMatch(/<fieldset[^>]*disabled/);
		expect(out).toMatch(/Answer in the chat/i);
	});
	it("an answered card shows the answer, labelled Answered, with no choices", () => {
		const out = html({
			item,
			reply: "Deploy all",
			actions: { disabled: false, onAnswer },
		});
		expect(out).toContain("Answered");
		expect(out).toContain("Deploy all");
		expect(out).not.toContain("user-question-option");
	});
});
