import { describe, expect, it } from "vitest";
import { claudeCodeTurnRevision } from "#/domain/claude-code-route";
import type { SessionItem } from "#/domain/session-item";
import {
	TURN_BOX_CLAUDE_MESSAGE_TAIL,
	TURN_BOX_HANDOFF_HISTORY_BYTES,
	TURN_BOX_PATHS,
} from "#/domain/turn-box-protocol";
import { FAKE_ITEMS_FROM, fakeEdge } from "../edge/turn-box-fake-edge";
import { TurnBoxEdgeClient } from "./turn-box-client";

/**
 * What crosses the wire between a box and the edge for one turn, whatever the
 * chat's length (docs/turn-runner-boxes.md, "What crosses the wire"): the
 * history download is the turn's own items and, for a Claude Code turn, the
 * last messages; every write is the turn's own items from the item its row
 * names. Measured here as the bytes of each request and response of a box
 * turn on chats of growing size (the real routes and the real box client over
 * an in-memory turn table).
 */
const CHAT_MESSAGES = [10, 200, 4_000];
const BIG = "x".repeat(3_000);

const item = (id: string, text = "") =>
	({ kind: "agentMessage", id, text }) as unknown as SessionItem;

async function turnOnChatOf(messageCount: number, claude: boolean) {
	const edge = await fakeEdge();
	// A long chat: its model messages are in the turn's row (a Claude Code
	// turn on a box reads only the last), and the chat's own items are in the
	// database, never sent (the fake's row holds only the turn's, as the
	// edge's history query returns).
	edge.row.messages = Array.from({ length: messageCount }, (_, index) => ({
		role: index % 2 ? "assistant" : "user",
		content: `${index}:${BIG}`,
	})) as never;
	edge.row.items = [item(FAKE_ITEMS_FROM, "the request")];
	if (claude) edge.row.connection_revision = claudeCodeTurnRevision();
	edge.queue.push({ ...edge.row });
	const sent: { path: string; request: number; response: number }[] = [];
	const counted = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const response = await edge.fetchEdge(input, init);
		const body = init?.body;
		sent.push({
			path: new URL(String(input instanceof Request ? input.url : input))
				.pathname,
			request:
				typeof body === "string"
					? body.length
					: body instanceof Uint8Array
						? body.length
						: 0,
			response: (await response.clone().text()).length,
		});
		return response;
	}) as typeof fetch;
	const client = new TurnBoxEdgeClient({
		edgeUrl: "https://edge.test",
		identity: edge.identity,
		fetch: counted,
		now: () => edge.state.now,
	});
	const session = await client.claim();
	if (!session) throw new Error("no turn claimed");
	return { edge, session, sent };
}

/** One turn's worth of box traffic: history, progress, a checkpoint, finalize. */
async function runTurn(messageCount: number, claude: boolean) {
	const { edge, session, sent } = await turnOnChatOf(messageCount, claude);
	const history = await session.history();
	const adapters = session.adapters();
	const items = [...history.items, item("a2", "an answer")];
	await adapters.checkpointApiTurn(
		null,
		[...history.messages, { role: "assistant", content: "done" } as never],
		items,
	);
	session.publishProgress([...items, item("a3", "more")]);
	await adapters.finalizeApiTurn(
		null,
		"completed",
		[...items, item("a3", "more")],
		[...history.messages, { role: "assistant", content: "done" } as never],
	);
	return { edge, session, sent, history };
}

describe("a Claude Code turn on a box moves only what the turn needs", () => {
	it("downloads the last messages and the turn's own items, never the chat, however long it is", async () => {
		const sizes: number[] = [];
		for (const messages of CHAT_MESSAGES) {
			const { sent, history } = await runTurn(messages, true);
			const download = sent.find((entry) =>
				entry.path.endsWith(TURN_BOX_PATHS.history),
			);
			sizes.push(download?.response ?? 0);
			expect(history.messages.length).toBeLessThanOrEqual(
				TURN_BOX_CLAUDE_MESSAGE_TAIL,
			);
			expect(history.items.map((entry) => entry.id)).toEqual([FAKE_ITEMS_FROM]);
		}
		// O(turn): the 4,000-message chat (12 MB of text) costs the box what a
		// 100-message one does, and nothing near the 8 MB hand-off size.
		expect(sizes[2]).toBeLessThanOrEqual(sizes[1] * 1.05);
		expect(sizes[2]).toBeLessThan(TURN_BOX_HANDOFF_HISTORY_BYTES / 10);
	});

	it("uploads only the turn's own items and the messages after the tail, whatever the chat's length", async () => {
		const uploads: number[] = [];
		for (const messages of CHAT_MESSAGES) {
			const { sent } = await runTurn(messages, true);
			uploads.push(
				sent
					.filter((entry) => !entry.path.endsWith(TURN_BOX_PATHS.history))
					.reduce((sum, entry) => sum + entry.request, 0),
			);
		}
		expect(uploads[2]).toBeLessThanOrEqual(uploads[1] * 1.05);
		expect(uploads[2]).toBeLessThan(TURN_BOX_HANDOFF_HISTORY_BYTES / 10);
	});

	it("writes back relative to the tail: the earlier messages stay in the row, in place", async () => {
		const { edge } = await runTurn(500, true);
		expect(edge.row.messages).toHaveLength(501);
		expect((edge.row.messages[0] as { content: string }).content).toMatch(
			/^0:/,
		);
		expect((edge.row.messages[499] as { content: string }).content).toMatch(
			/^499:/,
		);
		expect(edge.row.messages[500]).toEqual({
			role: "assistant",
			content: "done",
		});
		expect(edge.row.state).toBe("completed");
		expect(edge.state.written.map((write) => write.path)).toEqual([
			"checkpoint",
			"progress",
			"finalize",
		]);
	});

	it("names the turn's first item on every write (the explicit from)", async () => {
		const { sent, edge } = await runTurn(50, true);
		expect(edge.state.written.every((write) => write.items >= 1)).toBe(true);
		expect(
			sent.filter((entry) => entry.path.endsWith(TURN_BOX_PATHS.checkpoint)),
		).toHaveLength(1);
	});

	it("a progress, checkpoint or finalize that does not start at the turn's first item is refused and writes nothing", async () => {
		const { edge, session } = await turnOnChatOf(5, true);
		await session.history();
		edge.state.written.length = 0;
		const fetched = async (path: string, body: unknown) =>
			(
				await edge.fetchEdge(`https://edge.test${path}`, {
					method: "POST",
					headers: {
						authorization: `Bearer ${session.grant}`,
						"content-type": "application/json",
					},
					body: JSON.stringify(body),
				})
			).status;
		// A list of the chat's items without the turn's first one.
		const wrong = [item("older-1"), item(FAKE_ITEMS_FROM)];
		expect(
			await fetched(TURN_BOX_PATHS.progress, {
				from: FAKE_ITEMS_FROM,
				items: wrong,
			}),
		).toBe(400);
		expect(
			await fetched(TURN_BOX_PATHS.checkpoint, {
				messages: [],
				from: FAKE_ITEMS_FROM,
				items: wrong,
			}),
		).toBe(400);
		expect(
			await fetched(TURN_BOX_PATHS.finalize, {
				state: "completed",
				from: FAKE_ITEMS_FROM,
				items: wrong,
			}),
		).toBe(400);
		// A `from` the row does not name (another turn's, or the chat's start).
		expect(
			await fetched(TURN_BOX_PATHS.progress, {
				from: "older-1",
				items: [item("older-1")],
			}),
		).toBe(400);
		expect(edge.state.written).toEqual([]);
	});

	it("a Claude Code turn on a 13 MB chat is claimed by a box without a size refusal", async () => {
		const edge = await fakeEdge();
		edge.row.connection_revision = claudeCodeTurnRevision();
		// The database counted 13 MB of messages: a Claude Code turn counts none.
		edge.queue.push({
			...edge.row,
			history_bytes: 13 * 1024 * 1024,
		});
		const client = new TurnBoxEdgeClient({
			edgeUrl: "https://edge.test",
			identity: edge.identity,
			fetch: edge.fetchEdge,
			now: () => edge.state.now,
		});
		const claimed = await client.claim();
		expect(claimed?.turn.id).toBe(edge.row.id);
		expect(edge.calls).not.toContain("handToObject");
	});

	it("other turns keep their size guard on the model messages", async () => {
		const edge = await fakeEdge();
		edge.queue.push({ ...edge.row, history_bytes: 13 * 1024 * 1024 });
		const client = new TurnBoxEdgeClient({
			edgeUrl: "https://edge.test",
			identity: edge.identity,
			fetch: edge.fetchEdge,
			now: () => edge.state.now,
		});
		expect(await client.claim()).toBeNull();
		expect(edge.calls).toContain("handToObject");
	});
});
