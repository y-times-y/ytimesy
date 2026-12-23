import { expect, it, vi } from "vitest";
import type { DeviceMoveAnswer } from "#/domain/turn-box-protocol";
import { createMovedTurnRest } from "./moved-turn-rest";

const CHAT = "11111111-1111-4111-8111-111111111111";
const items = (count: number) =>
	Array.from({ length: count }, (_, n) => ({
		kind: "agentMessage",
		id: `i${n}`,
	}));

function world(count: number, answers: (DeviceMoveAnswer | Error)[]) {
	let unsent = true;
	const move = vi.fn(async (_request: unknown) => {
		const answer = answers.shift() ?? { ok: true as const };
		if (answer instanceof Error) throw answer;
		return answer;
	});
	const send = createMovedTurnRest({
		history: {
			unsentRest: () =>
				unsent ? [{ chatId: CHAT, after: "a1", items: items(count) }] : [],
			restSent: () => {
				unsent = false;
			},
		},
		move,
	});
	return { move, send, waiting: () => unsent };
}

it("sends the rest of the turn after the item it follows, once", async () => {
	const w = world(2, []);
	await w.send();
	await w.send();
	expect(w.move.mock.calls).toEqual([
		[{ op: "finish", chatId: CHAT, after: "a1", items: items(2) }],
	]);
	expect(w.waiting()).toBe(false);
});

it("sends a long turn in pieces, each after the last item of the one before", async () => {
	const w = world(150, []);
	await w.send();
	expect(
		w.move.mock.calls.map(([call]) => {
			const { after, items } = call as { after: string; items: unknown[] };
			return [after, items.length];
		}),
	).toEqual([
		["a1", 100],
		["i99", 50],
	]);
});

it("keeps it unsent without a network, while a cloud turn runs, and until every piece is there", async () => {
	const w = world(150, [
		new Error("offline"),
		{ ok: false, code: "running", message: "" },
		{ ok: true },
		new Error("offline"),
	]);
	await w.send();
	expect(w.waiting()).toBe(true);
	await w.send();
	expect(w.waiting()).toBe(true);
	await w.send();
	expect(w.waiting()).toBe(true);
	await w.send();
	expect(w.waiting()).toBe(false);
});

it("lets go when the chat is no longer in the cloud", async () => {
	const w = world(2, [{ ok: false, code: "not-found", message: "" }]);
	await w.send();
	expect(w.waiting()).toBe(false);
});

it("a command that turn left running here is not running in the cloud", async () => {
	const move = vi.fn(async (_request: unknown) => ({ ok: true as const }));
	const card = (background: Record<string, unknown>) => ({
		kind: "dynamicToolCall",
		id: "t1",
		background: { id: "c1", label: "pnpm dev", startedAt: 1, ...background },
	});
	await createMovedTurnRest({
		history: {
			unsentRest: () => [{ chatId: CHAT, after: "a1", items: [card({})] }],
			restSent: () => {},
		},
		move,
	})();
	expect(move.mock.calls[0]?.[0]).toMatchObject({
		items: [card({ exitCode: "interrupted" })],
	});
});
