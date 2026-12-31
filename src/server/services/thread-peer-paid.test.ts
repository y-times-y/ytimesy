import { expect, it, vi } from "vitest";
import { modelRouteId } from "#/domain/model-connection";
import type { SessionItem } from "#/domain/session-item";
import type { ThreadModel } from "#/domain/y-squared-models";
import { PEER_BILLING_UNKNOWN, peerPaidAnswer } from "./thread-peer-paid";

const model = (id: string, billing?: "plan" | "key"): ThreadModel => ({
	id,
	label: id.toUpperCase(),
	harness: "api",
	route: billing === "plan" ? "Claude plan" : "My key",
	tier: null,
	reasoning: [],
	speeds: [],
	usable: true,
	...(billing ? { billing } : {}),
});
const MODELS = [model("plan", "plan"), model("paid", "key"), model("maybe")];

const ask = (
	targetModelId: string,
	items: readonly SessionItem[] = [],
	askBeforePaid: boolean | undefined = true,
	ownModelId = "plan",
) => {
	const models = vi.fn(async () => ({ models: MODELS, askBeforePaid }));
	return {
		models,
		answer: peerPaidAnswer(
			{ ownModelId, targetModelId, targetTitle: 'Orders "API"' },
			{ models, items: async () => items },
		),
	};
};

it("asks nothing for a thread on a plan, on this chat's own model, or with the setting off", async () => {
	expect(await ask("plan").answer).toBeNull();
	expect(await ask("paid", [], false).answer).toBeNull();
	const own = ask("paid", [], true, "paid");
	expect(await own.answer).toBeNull();
	expect(own.models).not.toHaveBeenCalled();
});

it("asks the person before a thread runs on a paid key, naming it, and takes their yes", async () => {
	const asked = await ask("paid").answer;
	if (!asked || typeof asked === "string") throw new Error("not asked");
	expect(asked).toMatchObject({ endsTurn: true, paidModel: { id: "paid" } });
	const [question] = asked.questions;
	expect(question?.question).toBe(
		'Can this chat message "Orders API"? That thread runs on PAID, which is billed to an API key (My key), not to a plan.',
	);
	const card = {
		kind: "userQuestion",
		id: "q1",
		questions: asked.questions,
		paidModel: asked.paidModel,
	} as unknown as SessionItem;
	const reply = (label: string | undefined) =>
		({
			kind: "userMessage",
			id: "u1",
			text: `Paid model: ${label}`,
			sentBy: "person",
		}) as unknown as SessionItem;
	expect(
		await ask("paid", [card, reply(question?.options[0]?.label)]).answer,
	).toBeNull();
	expect(
		await ask("paid", [card, reply(question?.options[1]?.label)]).answer,
	).toMatch(/^Not sent: .*said no/);
	expect(await ask("paid", [card]).answer).toMatch(/have not answered/);
});

it("asks when what a turn costs is not known, or the setting could not be read", async () => {
	expect(await ask("maybe").answer).toMatchObject({ asked: true });
	expect(
		await peerPaidAnswer(
			{ ownModelId: "plan", targetModelId: "paid", targetTitle: "A" },
			{ models: async () => ({ models: MODELS }), items: async () => [] },
		),
	).toMatchObject({ asked: true });
});

it("never guesses about an API connection it cannot look up", async () => {
	const unread = (targetModelId: string, askBeforePaid: boolean) =>
		peerPaidAnswer(
			{ ownModelId: "plan", targetModelId, targetTitle: "A" },
			{
				models: async () => ({ models: [], askBeforePaid }),
				items: async () => [],
			},
		);
	const route = modelRouteId("9a1b2c3d-0000-4000-8000-000000000001", "gpt-6");
	expect(await unread(route, true)).toBe(PEER_BILLING_UNKNOWN);
	expect(await unread(route, false)).toBeNull();
	expect(await unread("claude-code/claude-opus-5-5", true)).toBeNull();
});
