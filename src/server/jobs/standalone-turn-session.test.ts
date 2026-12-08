import { describe, expect, it, vi } from "vitest";
import { ApiTurnCancelled } from "#/domain/api-turn-failure";
import { SessionItemId } from "#/domain/ids";
import type { SessionItem } from "#/domain/session-item";
import type { TurnBoxTurnIdentity } from "#/domain/turn-box-protocol";
import { StandaloneServerCall, TurnBoxTurnSession } from "./turn-box-client";
import { TurnPortUnavailable } from "./turn-ports";

const identity: TurnBoxTurnIdentity = {
	id: "11111111-1111-4111-8111-111111111111",
	session_id: "22222222-2222-4222-8222-222222222222",
	user_id: "user-1",
	connection_id: null,
	connection_revision: 'local:{"provider":"anthropic"}',
	model_id: "claude-sonnet-5-5",
	lease_id: "lease-1",
	settings: {},
	failover: null,
	run_attempts: 0,
};

const message = (id: string, text: string) =>
	({ kind: "userMessage", id: SessionItemId(id), text }) as SessionItem;

function make(ports = vi.fn(async () => ({ ok: true }))) {
	const events: { items: readonly SessionItem[]; settled?: string }[] = [];
	const session = TurnBoxTurnSession.standalone(identity, {
		ports,
		onLocalProgress: (event) => events.push(event),
	});
	return { session, ports, events };
}

describe("a standalone turn session (local-only chats)", () => {
	it("holds the turn's history on the computer: the seed, then each checkpoint", async () => {
		const { session } = make();
		const first = message("m1", "hello");
		session.seedHistory(
			{ messages: [{ role: "user", content: "hello" }], items: [first] },
			first.id,
			0,
		);
		expect((await session.history()).items).toEqual([first]);
		const answer = {
			kind: "agentMessage",
			id: SessionItemId("a1"),
			text: "hi",
		} as SessionItem;
		await session.checkpoint(
			[
				{ role: "user", content: "hello" },
				{ role: "assistant", content: "hi" },
			],
			[first, answer],
		);
		expect((await session.history()).items).toEqual([first, answer]);
		expect(session.savedHistory()?.items).toEqual([first, answer]);
	});

	it("renews, reserves and opens no socket without any server call, and finalizes locally", async () => {
		const { session, events } = make();
		const first = message("m1", "hello");
		session.seedHistory({ messages: [], items: [first] }, first.id, 0);
		expect(await session.openSocket()).toBe(false);
		expect(await session.renew()).toBe("renewed");
		await expect(session.reserve(1_000)).resolves.toBeUndefined();
		expect(await session.cancelRequested()).toBe(false);
		session.publishProgress([first]);
		expect(await session.finalize("completed", [first])).toBe("completed");
		// The window heard the settled turn.
		expect(events.at(-1)?.settled).toBe("completed");
	});

	it("answers ports from the computer, and an op it does not answer is unavailable", async () => {
		const ports = vi.fn(async (op: string) => {
			if (op === "devicePlacement") return { folder: "/work/app" };
			throw new TurnPortUnavailable(op);
		});
		const { session } = make(ports as never);
		expect(await session.port("devicePlacement", {})).toEqual({
			folder: "/work/app",
		});
		await expect(session.port("mcpListing", {})).rejects.toBeInstanceOf(
			TurnPortUnavailable,
		);
	});

	it("is stopped by the computer alone, and tells the loop", async () => {
		const { session } = make();
		const first = message("m1", "hello");
		session.seedHistory({ messages: [], items: [first] }, first.id, 0);
		const onCancel = vi.fn();
		session.onCancel = onCancel;
		session.cancelNow();
		expect(onCancel).toHaveBeenCalledOnce();
		expect(session.wasStopped()).toBe(true);
		expect(await session.renew()).toBe("cancel");
		expect(await session.cancelRequested()).toBe(true);
		await session.finalize("cancelled", [first]);
	});

	it("never reaches the server: a path that would is refused and named", async () => {
		const { session } = make();
		// history with nothing seeded would ask the server; here it refuses.
		await expect(session.history()).rejects.toBeInstanceOf(StandaloneServerCall);
		expect(session.contentStaysHereNow()).toBe(true);
		expect(session.wasStopped()).toBe(false);
		void ApiTurnCancelled;
	});
});
