import { describe, expect, it } from "vitest";
import { applyApiProgress } from "./api-progress";
import { isInternalChildTaskMessage } from "./child-task-activity";
import { SessionItemId } from "./ids";
import {
	decideOwnModel,
	latestOwnModelChange,
	OWN_MODEL_CHANGES_PER_REQUEST,
	ownModelContinuationText,
	ownModelToFollow,
} from "./own-model";
import {
	PAID_MODEL_NO,
	paidModelApproval,
	paidModelQuestion,
	paidModelYes,
} from "./paid-model";
import type { SessionItem, UserMessageItem } from "./session-item";
import { userQuestionAnswerText } from "./user-question";
import type { ThreadModel } from "./y-squared-models";

const model = (fields: Partial<ThreadModel> & { id: string }): ThreadModel => ({
	label: fields.id,
	harness: "api",
	route: "route",
	tier: "balanced",
	reasoning: ["low", "high"],
	defaultReasoning: "low",
	speeds: [],
	usable: true,
	billing: "plan",
	...fields,
});
const luna = model({ id: "gpt-6-luna", label: "GPT-6 Luna", harness: "codex" });
const claude = model({ id: "claude-code/opus", label: "Claude Opus" });
const paid = model({
	id: "api/c1/sol",
	label: "Sol",
	route: "My key",
	billing: "key",
});
const otherPaid = model({
	id: "api/c1/terra",
	label: "Terra",
	route: "My key",
	billing: "key",
});
const local = model({ id: "local/codex/gpt-6-luna", label: "Luna here" });
const models = [luna, claude, paid, otherPaid, local];

const message = (
	id: string,
	text: string,
	sentBy: UserMessageItem["sentBy"] = "person",
): SessionItem => ({
	kind: "userMessage",
	id: SessionItemId(id),
	text,
	...(sentBy ? { sentBy } : {}),
});
const asks = (which: ThreadModel, id = "card", tool = "change_model") =>
	applyApiProgress([], "t1", {
		type: "tool-result",
		id,
		name: tool,
		output: { asked: true, ...paidModelQuestion(which) },
	});
const answer = (which: ThreadModel, label: string) =>
	userQuestionAnswerText(paidModelQuestion(which).questions, [[label]]);
const changed = (id: string, at = 1): SessionItem[] =>
	applyApiProgress([], "t1", {
		type: "tool-result",
		id,
		name: "change_model",
		output: {
			changed: true,
			modelChange: {
				modelId: claude.id,
				harness: "api",
				label: "Claude Opus",
				reasoning: "high",
				at,
			},
		},
	});

const decide = (
	request: Parameters<typeof decideOwnModel>[0]["request"],
	over: Partial<Parameters<typeof decideOwnModel>[0]> = {},
) =>
	decideOwnModel({
		request,
		now: { modelId: luna.id, reasoning: "low" },
		models,
		askBeforePaid: true,
		approvalItems: [message("u1", "go")],
		ownItems: [message("u1", "go")],
		helper: false,
		...over,
	});

describe("an agent's own model", () => {
	it("changes model, reasoning, or both, freely on a subscription", () => {
		expect(decide({ model: claude.id, reasoning: "high" })).toMatchObject({
			kind: "change",
			model: { listedModelId: claude.id, reasoning: "high" },
		});
		expect(decide({ reasoning: "high" })).toMatchObject({
			kind: "change",
			model: { listedModelId: luna.id, reasoning: "high" },
		});
		// The level it works at goes along where the new model has it.
		expect(
			decide(
				{ model: claude.id },
				{ now: { modelId: luna.id, reasoning: "high" } },
			),
		).toMatchObject({ kind: "change", model: { reasoning: "high" } });
	});

	it("says so when nothing would change, or nothing was asked", () => {
		expect(decide({ model: luna.id, reasoning: "low" })).toMatchObject({
			kind: "refused",
			error: expect.stringContaining("already"),
		});
		expect(decide({})).toMatchObject({ kind: "refused" });
	});

	it("keeps a cloud chat off this computer's models, and the other way round", () => {
		expect(decide({ model: local.id })).toMatchObject({ kind: "refused" });
		expect(
			decide({ model: claude.id }, { now: { modelId: local.id } }),
		).toMatchObject({ kind: "refused" });
	});

	it("stops a loop: a few changes per message of the person, then no more", () => {
		const items = [
			message("u1", "go"),
			...Array.from({ length: OWN_MODEL_CHANGES_PER_REQUEST }, (_, index) =>
				changed(`c${index}`),
			).flat(),
			message("w1", ownModelContinuationText("Claude Opus"), "wake"),
		];
		expect(decide({ model: claude.id }, { ownItems: items })).toMatchObject({
			kind: "refused",
			error: expect.stringContaining("since the person's last message"),
		});
		expect(
			decide(
				{ model: claude.id },
				{ ownItems: [...items, message("u2", "more")] },
			),
		).toMatchObject({ kind: "change" });
	});
});

describe("a model billed to an API key", () => {
	it("is asked about first, unless the person turned that off", () => {
		expect(decide({ model: paid.id })).toMatchObject({
			kind: "ask",
			model: { id: paid.id },
		});
		expect(decide({ model: paid.id }, { askBeforePaid: false })).toMatchObject({
			kind: "change",
		});
	});

	it("asks nothing for the paid model the chat is on already", () => {
		expect(
			decide(
				{ reasoning: "high" },
				{ now: { modelId: paid.id, reasoning: "low" } },
			),
		).toMatchObject({ kind: "change" });
	});

	it("a helper cannot ask: its lead's chat holds the answer", () => {
		expect(decide({ model: paid.id }, { helper: true })).toMatchObject({
			kind: "refused",
			error: expect.stringContaining("main agent"),
		});
		expect(
			decide(
				{ model: paid.id },
				{
					helper: true,
					approvalItems: [
						...asks(paid),
						message("u2", answer(paid, paidModelYes(paid))),
					],
				},
			),
		).toMatchObject({ kind: "change" });
	});

	it("the person's yes on the card counts, for that model only", () => {
		const items = [
			...asks(paid),
			message("u2", answer(paid, paidModelYes(paid))),
			message("u3", "thanks"),
		];
		expect(paidModelApproval(items, paid.id)).toBe("yes");
		expect(paidModelApproval(items, otherPaid.id)).toBe("none");
		expect(decide({ model: paid.id }, { approvalItems: items })).toMatchObject({
			kind: "change",
		});
		expect(
			decide({ model: otherPaid.id }, { approvalItems: items }),
		).toMatchObject({ kind: "ask" });
	});

	it("nothing but the person's own answer is a yes", () => {
		const yes = answer(paid, paidModelYes(paid));
		for (const sentBy of ["super-agent", "helper", "lead", "wake", "app"])
			expect(
				paidModelApproval(
					[...asks(paid), message("u2", yes, sentBy as never)],
					paid.id,
				),
			).toBe("open");
		// No mark at all (an older row): not the person's.
		expect(
			paidModelApproval(
				[
					...asks(paid),
					{ kind: "userMessage", id: SessionItemId("u2"), text: yes },
				],
				paid.id,
			),
		).toBe("open");
		// Words without a card, or before it.
		expect(paidModelApproval([message("u2", yes)], paid.id)).toBe("none");
		expect(
			paidModelApproval([message("u2", yes), ...asks(paid)], paid.id),
		).toBe("open");
	});

	it("a card the agent wrote itself with ask_user never counts", () => {
		const forged = applyApiProgress([], "t1", {
			type: "tool-result",
			id: "card",
			name: "ask_user",
			output: { asked: true, ...paidModelQuestion(paid) },
		});
		expect(forged[0]).not.toHaveProperty("paidModel");
		expect(
			paidModelApproval(
				[...forged, message("u2", answer(paid, paidModelYes(paid)))],
				paid.id,
			),
		).toBe("none");
	});

	it("an answer to one model's card is no yes to another's", () => {
		const items = [
			...asks(paid, "one"),
			...asks(otherPaid, "two"),
			message("u2", answer(paid, paidModelYes(paid))),
		];
		expect(paidModelApproval(items, otherPaid.id)).toBe("no");
		expect(paidModelApproval(items, paid.id)).not.toBe("yes");
	});

	it("a no holds until the person writes again; an open card is not asked twice", () => {
		const no = [...asks(paid), message("u2", answer(paid, PAID_MODEL_NO))];
		expect(paidModelApproval(no, paid.id)).toBe("no");
		expect(decide({ model: paid.id }, { approvalItems: no })).toMatchObject({
			kind: "refused",
		});
		expect(
			decide(
				{ model: paid.id },
				{ approvalItems: [...no, message("u3", "use Sol after all")] },
			),
		).toMatchObject({ kind: "ask" });
		expect(
			decide({ model: paid.id }, { approvalItems: asks(paid) }),
		).toMatchObject({
			kind: "refused",
			error: expect.stringContaining("not answered"),
		});
	});

	it("keeps two long names apart in the yes, which has a length limit", () => {
		const long = "A very long model name that goes on and on and on, edition";
		expect(paidModelYes({ label: `${long} one`, route: "Key" })).not.toBe(
			paidModelYes({ label: `${long} two`, route: "Key" }),
		);
		expect(
			paidModelYes({ label: long, route: "A connection" }).length,
		).toBeLessThanOrEqual(60);
	});
});

describe("what the chat shows", () => {
	it("one quiet line per change, with what the composer follows", () => {
		expect(changed("c1", 5)).toEqual([
			{
				kind: "notice",
				id: "t1:c1",
				message: "Model changed to Claude Opus · high by the agent",
				modelChange: {
					modelId: claude.id,
					harness: "api",
					label: "Claude Opus",
					reasoning: "high",
					at: 5,
				},
			},
		]);
	});

	it("a helper it could not start unasked shows the question instead", () => {
		const started = applyApiProgress([], "t1", {
			type: "tool-call",
			id: "card",
			name: "agent",
			input: { role: "researcher", model: paid.id },
		});
		const shown = applyApiProgress(started, "t1", {
			type: "tool-result",
			id: "card",
			name: "agent",
			output: { asked: true, ...paidModelQuestion(paid) },
		});
		expect(shown).toEqual([
			expect.objectContaining({
				kind: "userQuestion",
				paidModel: { id: paid.id, label: "Sol" },
			}),
		]);
	});

	it("the message that carries on is ytimesy's own, never a bubble", () => {
		expect(
			isInternalChildTaskMessage(ownModelContinuationText("Claude Opus")),
		).toBe(true);
	});
});

describe("the person's pick after a change wins", () => {
	const items = [message("u1", "go"), ...changed("c1", 100)];
	it("the composer follows a change made after the last pick", () => {
		expect(latestOwnModelChange(items)).toMatchObject({ at: 100 });
		expect(ownModelToFollow(items, undefined)).toMatchObject({
			modelId: claude.id,
		});
		expect(ownModelToFollow(items, 50)).toMatchObject({
			modelId: claude.id,
		});
	});
	it("a later pick, or a later message, is what counts", () => {
		expect(ownModelToFollow(items, 150)).toBeNull();
		expect(
			ownModelToFollow([...items, message("u2", "next")], undefined),
		).toBeNull();
		// The turn that carries on by itself is not the person's.
		expect(
			ownModelToFollow(
				[...items, message("w", ownModelContinuationText("x"), "wake")],
				undefined,
			),
		).toMatchObject({ modelId: claude.id });
	});
});
