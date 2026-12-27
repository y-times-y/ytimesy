import { describe, expect, it, vi } from "vitest";
import { NO_PEER_THREAD } from "#/domain/thread-peer";
import { PEER_BILLING_UNKNOWN } from "./thread-peer-paid";
import {
	LOCAL_PEER_READ,
	LOCAL_PEER_SEND,
	readPeerThread,
	sendPeerMessage,
} from "./thread-peer-read";

const chat = (over: Record<string, unknown> = {}) => ({
	id: T2,
	projectId: "p1",
	title: "Fix login",
	turnStatus: "idle",
	parentSessionId: null,
	agentRole: null,
	...over,
});

const T1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const T2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
/** Which chats are local for privacy in a test. */
const none = async () => new Set<string>();
const byNumber = async (_u: string, _p: string, n: number) =>
	n === 52 ? T2 : null;

function run(
	over: Record<string, unknown> | null,
	y2 = false,
	id = T2,
	local: () => Promise<Set<string>> = none,
) {
	const outcome = vi.fn(async () => ({
		items: [{ kind: "agentMessage", text: "Done, PR #4" }],
		canvases: [],
	}));
	return {
		outcome,
		text: readPeerThread(
			{ userId: "u1", projectId: "p1", selfId: T1, id },
			{
				metadata: (async () => (over === null ? null : chat(over))) as never,
				outcome: outcome as never,
				isY2: async () => y2,
				local: local as never,
				byNumber,
			},
		),
	};
}

describe("readPeerThread", () => {
	it("reads a same-project root thread's reply", async () => {
		expect(await run({}).text).toContain("Done, PR #4");
		expect(await run({}).text).toContain("message_thread asks it");
	});
	it.each([
		["unknown", null],
		["other project", { projectId: "p2" }],
		["a subagent", { parentSessionId: "t9" }],
		["a helper", { agentRole: "writer" }],
	])("refuses %s", async (_name, over) => {
		const r = run(over);
		expect(await r.text).toBe(NO_PEER_THREAD);
		expect(r.outcome).not.toHaveBeenCalled();
	});
	it("resolves a thread's name and refuses ids that are neither", async () => {
		expect(await run({}, false, "ytimesy-52").text).toContain("Done, PR #4");
		expect(await run({}, false, "@ytimesy-52").text).toContain("Done, PR #4");
		for (const junk of ["ytimesy-99", "ytimesy", "'; drop table x;--", "52x"])
			expect(await run({}, false, junk).text).toBe(NO_PEER_THREAD);
	});
	it("refuses Y² and itself", async () => {
		expect(await run({}, true).text).toBe(NO_PEER_THREAD);
		expect(await run({}, false, T1).text).toBe(NO_PEER_THREAD);
	});
});

describe("a thread named by its title", () => {
	const others = async () => [
		{ id: T2, title: "Fix login", working: false },
		{ id: "t3", title: "Fix the login page's colours", working: true },
	];
	const read = (id: string) =>
		readPeerThread(
			{ userId: "u1", projectId: "p1", selfId: T1, id },
			{
				metadata: (async () => chat()) as never,
				outcome: (async () => ({
					items: [{ kind: "agentMessage", text: "Done, PR #4" }],
					canvases: [],
				})) as never,
				isY2: async () => false,
				local: none as never,
				byNumber,
				others,
			},
		);
	it("is found, and an unknown or shared name answers with the project's threads", async () => {
		expect(await read("fix login")).toContain("Done, PR #4");
		for (const name of ["the parser", "login"]) {
			const text = await read(name);
			expect(text).toContain(NO_PEER_THREAD);
			expect(text).toContain(`"Fix login" (id ${T2}, idle)`);
			expect(text).toContain("(id t3, working)");
		}
	});
});

describe("sendPeerMessage", () => {
	const base = {
		userId: "u1",
		projectId: "p1",
		selfId: T1,
		id: T2,
		text: "Please rebase",
		mode: "queue" as const,
		exchangeId: "x1",
		hop: 1,
		turnId: "turn-1",
		machines: {} as never,
	};
	function go(
		target: Record<string, unknown> | null,
		over = {},
		local: () => Promise<Set<string>> = none,
		delivery?: string,
		deps: Record<string, unknown> = {},
	) {
		const send = vi.fn(async () => ({ turnStatus: "running", delivery }));
		const result = sendPeerMessage(
			{ ...base, ...over },
			{
				metadata: (async (_u: string, id: string) =>
					id === T1
						? chat({ id: T1, title: "Main work" })
						: target === null
							? null
							: chat(target)) as never,
				isY2: async () => false,
				local: local as never,
				send: send as never,
				sentTo: async () => [],
				recordSend: async () => undefined,
				paid: async () => null,
				...deps,
			},
		);
		return { send, result };
	}
	it("asks about a paid key before anything is sent, and never guesses when that cannot be read", async () => {
		const asked = { asked: true, endsTurn: true, questions: [] };
		const paid = vi.fn(async (_at: unknown) => asked);
		const first = go({ listedModelId: "api/x" }, {}, none, undefined, { paid });
		expect(await first.result).toBe(asked);
		expect(paid.mock.calls[0]?.[0]).toMatchObject({
			targetModelId: "api/x",
			targetTitle: "Fix login",
			selfId: T1,
		});
		expect(first.send).not.toHaveBeenCalled();
		const unread = go({ listedModelId: "api/x" }, {}, none, undefined, {
			paid: async () => {
				throw new Error("db down");
			},
		});
		expect(await unread.result).toBe(PEER_BILLING_UNKNOWN);
		expect(unread.send).not.toHaveBeenCalled();
	});
	it("a loop guard that cannot be read stops nothing", async () => {
		const { result } = go({}, {}, none, undefined, {
			sentTo: async () => {
				throw new Error("db down");
			},
		});
		expect(await result).toContain("its turn started");
	});
	it("sends a wrapped peer message through the send path", async () => {
		const { send, result } = go({ listedModelId: "m", harness: "api" });
		expect(await result).toContain("its turn started");
		const body = (send.mock.calls[0] as unknown[])[2] as { text: string };
		expect(body.text).toContain(`[Message from thread "Main work" (id ${T1})`);
		expect(body.text).toContain("Please rebase");
	});
	it("a local thread's message does not reach a cloud thread; a local one can message a local one", async () => {
		const blocked = go({}, {}, async () => new Set([T1]));
		expect(await blocked.result).toBe(LOCAL_PEER_SEND);
		expect(blocked.send).not.toHaveBeenCalled();
		const failed = go({}, {}, async () => {
			throw new Error("db down");
		});
		expect(await failed.result).toBe(LOCAL_PEER_SEND);
		const both = go({}, {}, async () => new Set([T1, T2]));
		expect(await both.result).toContain("its turn started");
		// A cloud thread may write to a local one: nothing local leaves.
		const toLocal = go({}, {}, async () => new Set([T2]));
		expect(await toLocal.result).toContain("its turn started");
	});
	it("says queued when the steer's mark was not kept, and started when the turn had ended", async () => {
		const say = (delivery?: string) =>
			go({ turnStatus: "running" }, { mode: "steer" as const }, none, delivery)
				.result;
		expect(await say("queued")).toContain("Queued for");
		expect(await say()).toContain("Queued for");
		expect(await say("started")).toContain("its turn started");
	});
	it("steers a running thread with a released row", async () => {
		const { send, result } = go(
			{ turnStatus: "running" },
			{ mode: "steer" as const },
			none,
			"steered",
		);
		expect(await result).toContain("next step");
		expect((send.mock.calls[0] as unknown[])[2]).toMatchObject({
			released: true,
		});
	});
	it.each([
		["unknown", null],
		["other project", { projectId: "p2" }],
		["a helper", { agentRole: "writer" }],
	])("refuses %s without sending", async (_n, target) => {
		const { send, result } = go(target);
		expect(await result).toBe(NO_PEER_THREAD);
		expect(send).not.toHaveBeenCalled();
	});
});

describe("local threads and peer reads", () => {
	it("a cloud thread cannot read a local thread's replies; a local one can", async () => {
		const hidden = run({}, false, T2, async () => new Set([T2]));
		const text = await hidden.text;
		expect(text).toContain(LOCAL_PEER_READ);
		expect(text).not.toContain("Done, PR #4");
		expect(hidden.outcome).not.toHaveBeenCalled();
		const both = run({}, false, T2, async () => new Set([T1, T2]));
		expect(await both.text).toContain("Done, PR #4");
	});

	it("a failed lookup hides a thread's replies", async () => {
		const failed = run({}, false, T2, async () => {
			throw new Error("lookup failed");
		});
		expect(await failed.text).toContain(LOCAL_PEER_READ);
	});
});
