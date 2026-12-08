import { describe, expect, it } from "vitest";
import type {
	DeviceMoveAnswer,
	DeviceMoveRequest,
} from "../../../../src/domain/turn-box-protocol.ts";
import { moveCloudChatToComputer } from "./move-to-computer.ts";

/**
 * Move to computer for a local-only user (docs/design/local-only-chats.md, 4.6):
 * read the cloud chat as its owner, write the local copy, and only then ask the
 * server to delete the cloud chat. A failure before the local write changes
 * nothing anywhere; a failed delete keeps both copies and says so.
 */
const CHAT = "11111111-1111-4111-8111-111111111111";
const item = (id: string) => ({ kind: "userMessage", id, text: id });

function world(over: { total?: number; pageSize?: number } = {}) {
	const total = over.total ?? 3;
	const size = over.pageSize ?? 2;
	const all = Array.from({ length: total }, (_, i) => item(`i${i}`));
	const sent: DeviceMoveRequest[] = [];
	const state = {
		written: null as null | { chatId: string; items: unknown[] },
		readAnswer: null as null | DeviceMoveAnswer,
		deleteAnswer: { ok: true } as DeviceMoveAnswer,
		writeResult: true,
		deleteThrows: false,
	};
	const client = {
		move: async (request: DeviceMoveRequest): Promise<DeviceMoveAnswer> => {
			sent.push(request);
			if (request.op === "read") {
				if (state.readAnswer) return state.readAnswer;
				const page = all.slice(request.from, request.from + size);
				return {
					ok: true,
					title: "In cloud",
					branch: "ytimesy/c1",
					repository: "alice/app",
					inCloud: true,
					total,
					items: page.map((value, i) => ({
						position: request.from + i,
						item: value,
					})),
				};
			}
			if (request.op === "delete") {
				if (state.deleteThrows) throw new Error("offline");
				return state.deleteAnswer;
			}
			return { ok: true };
		},
	};
	const store = {
		adoptCloudChat: (input: { chatId: string; items: readonly unknown[] }) => {
			if (!state.writeResult) return false;
			state.written = { chatId: input.chatId, items: [...input.items] };
			return true;
		},
	};
	return { client, store, sent, state, all };
}

const run = (w: ReturnType<typeof world>) =>
	moveCloudChatToComputer({
		client: w.client,
		store: w.store as never,
		chatId: CHAT,
		folder: "/work/app",
	});

describe("moving a cloud chat to this computer", () => {
	it("reads every page, writes the local chat whole, then deletes the cloud copy last", async () => {
		const w = world({ total: 5, pageSize: 2 });
		const result = await run(w);
		expect(result).toEqual({ ok: true, items: 5, branch: "ytimesy/c1" });
		expect(w.state.written?.items).toEqual(w.all);
		expect(w.sent.map((s) => s.op)).toEqual(["read", "read", "read", "delete"]);
		expect(
			w.sent
				.filter((s) => s.op === "read")
				.map((s) => (s as { from: number }).from),
		).toEqual([0, 2, 4]);
	});

	it("changes nothing when the cloud chat cannot be read (refused, running, or not the person's)", async () => {
		const w = world();
		w.state.readAnswer = {
			ok: false,
			code: "running",
			message:
				"That chat is working in the cloud. Stop it first, then move it.",
		};
		expect(await run(w)).toEqual({
			ok: false,
			message:
				"That chat is working in the cloud. Stop it first, then move it.",
		});
		expect(w.state.written).toBeNull();
		expect(w.sent.map((s) => s.op)).toEqual(["read"]);
	});

	it("deletes nothing when the local write fails or the computer already holds the chat", async () => {
		const w = world();
		w.state.writeResult = false;
		const result = await run(w);
		expect(result).toMatchObject({ ok: false });
		expect(w.sent.some((s) => s.op === "delete")).toBe(false);
	});

	it("says when the cloud copy could not be deleted: the chat is here, and both copies exist until it is", async () => {
		const w = world();
		w.state.deleteAnswer = {
			ok: false,
			code: "not-found",
			message:
				"The cloud chat was not deleted (it is not yours, or it is working).",
		};
		expect(await run(w)).toMatchObject({
			ok: true,
			cloudCopyKept: true,
		});
		const thrown = world();
		thrown.state.deleteThrows = true;
		expect(await run(thrown)).toMatchObject({ ok: true, cloudCopyKept: true });
		expect(thrown.state.written).not.toBeNull();
	});

	it("will not read without end: a server that never stops sending pages is cut off", async () => {
		const w = world({ total: 5, pageSize: 2 });
		const original = w.client.move;
		w.client.move = async (request) => {
			const answer = await original(request);
			// A server that keeps claiming more items than it sends.
			return answer.ok && request.op === "read"
				? { ...answer, total: 10_000_000, items: [] }
				: answer;
		};
		const result = await run(w);
		expect(result).toMatchObject({ ok: false });
		expect(w.state.written).toBeNull();
	});
});
