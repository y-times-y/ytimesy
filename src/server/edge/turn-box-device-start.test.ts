import { describe, expect, it } from "vitest";
import { TURN_BOX_PATHS } from "../../domain/turn-box-protocol";
import { FAKE_TURN, fakeEdge } from "./turn-box-fake-edge";

const BODY = {
	chatId: FAKE_TURN.session_id,
	turnId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
	leaseId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
	startedAt: 1_700_000_000_000,
	messageId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
	text: "hello",
	modelId: "local:anthropic:claude-sonnet-5-5",
};

async function post(
	edge: Awaited<ReturnType<typeof fakeEdge>>,
	body: unknown,
	identity = edge.deviceIdentity,
) {
	return edge.fetchEdge(
		new Request(`https://edge.test${TURN_BOX_PATHS.deviceStart}`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${identity}`,
				"content-type": "application/json",
			},
			body: JSON.stringify(body),
		}),
	);
}

describe("the edge's registration of a computer's own send", () => {
	it("creates the turn with the computer's id and answers a grant for it", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		const response = await post(edge, BODY);
		expect(response.status).toBe(200);
		const answer = (await response.json()) as {
			ok: boolean;
			grant: string;
			turn: { id: string; lease_id: string; session_id: string };
		};
		expect(answer.ok).toBe(true);
		expect(answer.turn).toMatchObject({
			id: BODY.turnId,
			lease_id: BODY.leaseId,
			session_id: BODY.chatId,
		});
		// The grant works on the turn's own endpoints (the lease is the computer's).
		const renewed = await edge.fetchEdge(
			new Request(`https://edge.test${TURN_BOX_PATHS.renew}`, {
				method: "POST",
				headers: {
					authorization: `Bearer ${answer.grant}`,
					"content-type": "application/json",
				},
				body: "{}",
			}),
		);
		expect(renewed.status).toBe(200);
		// The claim path has nothing for the same send.
		expect(edge.deviceQueue).toEqual([]);
	});

	it("answers a refusal as data, with the reason, and issues no grant", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		edge.state.startVerdict = {
			code: "refused",
			message: "Usage window used up.",
		};
		const answer = (await (await post(edge, BODY)).json()) as Record<
			string,
			unknown
		>;
		expect(answer).toEqual({
			ok: false,
			code: "refused",
			message: "Usage window used up.",
		});
	});

	it("is refused without a device identity, for a revoked computer, and when local chats are off", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		expect((await post(edge, BODY, "not-an-identity")).status).toBe(401);
		edge.state.deviceRevoked = true;
		expect((await post(edge, BODY)).status).toBe(403);
		const off = await fakeEdge({ deviceUsers: "someone-else" });
		expect((await post(off, BODY)).status).toBe(403);
		expect(off.state.started).toEqual([]);
	});

	it("rejects a malformed body and answers 404 on an edge without the operation", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		expect((await post(edge, { ...BODY, turnId: "nope" })).status).toBe(400);
		expect((await post(edge, { ...BODY, text: "" })).status).toBe(400);
		const none = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		delete (none.ops as { startDeviceSend?: unknown }).startDeviceSend;
		expect((await post(none, BODY)).status).toBe(404);
	});
});

describe("a content-free registration at the edge (local-first phase 3)", () => {
	const FREE = (() => {
		const { text: _text, ...rest } = BODY;
		return { ...rest, contentFree: true, modelId: "local/codex/gpt-5" };
	})();
	const send = (
		edge: Awaited<ReturnType<typeof fakeEdge>>,
		grant: string,
		path: string,
		body: unknown,
	) =>
		edge.fetchEdge(
			new Request(`https://edge.test${path}`, {
				method: "POST",
				headers: {
					authorization: `Bearer ${grant}`,
					"content-type": "application/json",
				},
				body: JSON.stringify(body),
			}),
		);

	it("answers contentHome and accepts state-only writes (no items) for that turn", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		const answer = (await (await post(edge, FREE)).json()) as {
			ok: boolean;
			grant: string;
			contentHome?: string;
		};
		expect(answer).toMatchObject({ ok: true, contentHome: "device" });
		const empty = { from: "-", items: [] };
		expect(
			(
				await send(edge, answer.grant, TURN_BOX_PATHS.checkpoint, {
					...empty,
					messages: [],
				})
			).status,
		).toBe(200);
		expect(
			(await send(edge, answer.grant, TURN_BOX_PATHS.progress, empty)).status,
		).toBe(200);
		expect(
			(
				await send(edge, answer.grant, TURN_BOX_PATHS.finalize, {
					...empty,
					state: "completed",
				})
			).status,
		).toBe(200);
		expect(edge.state.written.every((write) => write.items === 0)).toBe(true);
	});

	it("an ordinary turn still refuses a write that carries no items", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		const answer = (await (await post(edge, BODY)).json()) as { grant: string };
		expect(
			(
				await send(edge, answer.grant, TURN_BOX_PATHS.progress, {
					from: "-",
					items: [],
				})
			).status,
		).toBe(400);
	});
});
