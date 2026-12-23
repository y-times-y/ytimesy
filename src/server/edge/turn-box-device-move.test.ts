import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { TURN_BOX_PATHS } from "../../domain/turn-box-protocol";
import { FAKE_TURN, fakeEdge } from "./turn-box-fake-edge";

/**
 * A computer's move steps (local-only chats, docs/design/local-only-chats.md
 * 4.6) through the edge: device identity only, the local-only rollout only,
 * strict bodies, and the answer is the service's.
 */
type Deps = { localOnly?: (id: string) => boolean };
const ids = { move: randomUUID(), chat: randomUUID() };

async function post(
	edge: Awaited<ReturnType<typeof fakeEdge>>,
	body: unknown,
	identity = edge.deviceIdentity,
) {
	return edge.fetchEdge(
		new Request(`https://edge.test${TURN_BOX_PATHS.deviceMove}`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${identity}`,
				"content-type": "application/json",
			},
			body: JSON.stringify(body),
		}),
	);
}

const stage = {
	op: "stage",
	moveId: ids.move,
	chatId: ids.chat,
	from: 0,
	items: [{ kind: "userMessage", id: "u1", text: "hi" }],
};

async function onlyEdge(only = true) {
	const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
	(edge.deps as Deps).localOnly = () => only;
	return edge;
}

describe("the edge's move path for a computer", () => {
	it("passes a valid step to the service and returns its answer", async () => {
		const edge = await onlyEdge();
		edge.state.moveAnswer = { ok: true, staged: 1 };
		const response = await post(edge, stage);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ ok: true, staged: 1 });
		expect(edge.state.moves).toEqual([stage]);
	});

	it("answers not-local-only, and calls nothing, for a user without the rollout", async () => {
		const edge = await onlyEdge(false);
		const answer = (await (await post(edge, stage)).json()) as {
			ok: boolean;
			code: string;
		};
		expect(answer).toMatchObject({ ok: false, code: "not-local-only" });
		expect(edge.state.moves).toEqual([]);
	});

	it("refuses a wrong identity, a revoked device, and a body of another shape", async () => {
		const edge = await onlyEdge();
		expect((await post(edge, stage, "nonsense")).status).toBe(401);
		expect((await post(edge, { ...stage, items: [] })).status).toBe(400);
		expect((await post(edge, { ...stage, moveId: "not-a-uuid" })).status).toBe(
			400,
		);
		expect((await post(edge, { op: "wipe-everything" })).status).toBe(400);
		edge.state.deviceRevoked = true;
		expect((await post(edge, stage)).status).toBe(403);
		expect(edge.state.moves).toEqual([]);
	});

	it("takes every step: commit, abort, secret, read, return and the old delete", async () => {
		const edge = await onlyEdge();
		const steps = [
			{
				op: "commit",
				moveId: ids.move,
				chatId: ids.chat,
				count: 1,
				branch: "ytimesy/local-1",
				repository: "alice/app",
			},
			{ op: "abort", moveId: ids.move },
			{
				op: "secret",
				chatId: ids.chat,
				scope: "project",
				name: "TOKEN",
				kind: "runtime",
				value: "s3cret-value",
			},
			{ op: "read", chatId: ids.chat },
			{ op: "delete", chatId: ids.chat },
			{ op: "return", chatId: ids.chat, rev: "7" },
		];
		for (const step of steps) expect((await post(edge, step)).status).toBe(200);
		expect(edge.state.moves).toHaveLength(6);
		// A read with no position starts at the beginning.
		expect(edge.state.moves[3]).toMatchObject({ op: "read", from: 0 });
	});
});
