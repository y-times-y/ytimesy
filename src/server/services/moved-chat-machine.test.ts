import { describe, expect, it } from "vitest";
import {
	type ChatMachine,
	chatMachineWork,
	removeChatMachine,
} from "./moved-chat-machine";

/**
 * A chat's cloud machine around a move: work only it holds stops the move, and
 * it is deleted only after a clean check, only when it is this chat's own by id
 * and by name.
 */
const CLEAN = "changed 0\nnew 0\nunpushed 0\nstashes 0\ndone\n";
const WORK = "changed 2\nnew 1\nunpushed 0\nstashes 0\ndone\n";
const own: ChatMachine = {
	onComputer: true,
	ref: "vm-1",
	named: true,
	shared: false,
	ranInCloud: true,
	checkouts: ["/home/ubuntu/app"],
};
function world(
	answers: readonly (string | Error)[] = [CLEAN],
	start?: Error,
	destroy?: Error,
	/** What the provider answers when asked for this very machine. */
	provider: boolean | Error = false,
) {
	const calls: string[] = [];
	const left = [...answers];
	const machines = {
		ensureRunning: async (id: string) => {
			calls.push(`start ${id}`);
			if (start) throw start;
			return id;
		},
		exec: async (id: string) => {
			calls.push(`check ${id}`);
			const answer = left.shift() ?? CLEAN;
			if (answer instanceof Error) throw answer;
			return { exitCode: 0, stdout: answer, stderr: "" };
		},
		confirmedGone: async (id: string) => {
			calls.push(`ask ${id}`);
			if (provider instanceof Error) throw provider;
			return provider;
		},
		destroy: async (id: string) => {
			calls.push(`destroy ${id}`);
			if (destroy) throw destroy;
		},
	} as never;
	return { machines, calls };
}
const gone = new Error("VM vm-1 not found");

describe("before a chat leaves the cloud", () => {
	it("a clean machine lets it go, and is not deleted", async () => {
		const w = world();
		expect(await chatMachineWork(w.machines, own)).toEqual({ ok: true });
		expect(w.calls).toEqual(["start vm-1", "check vm-1"]);
	});
	it("work on it keeps the chat there, and is named", async () => {
		expect(await chatMachineWork(world([WORK]).machines, own)).toEqual({
			ok: false,
			found: ["2 changed files", "1 new file"],
		});
	});
	it("every repository of the project is looked at", async () => {
		const w = world([CLEAN, WORK]);
		expect(
			await chatMachineWork(w.machines, {
				...own,
				checkouts: ["/home/ubuntu/app", "/home/ubuntu/api"],
			}),
		).toEqual({ ok: false, found: ["2 changed files", "1 new file"] });
	});
	it("a check that fails keeps the chat there", async () => {
		const unknown = { ok: false, found: [] };
		for (const w of [
			world([], new Error("start capacity queue")),
			world([], gone),
			// Also when it is really gone: what it held cannot be known.
			world([], gone, undefined, true),
			world([new Error("timed out")]),
			world(["cut sho"]),
		])
			expect(await chatMachineWork(w.machines, own)).toEqual(unknown);
		expect(
			await chatMachineWork(world().machines, { ...own, checkouts: [] }),
		).toEqual(unknown);
		// It ran in the cloud, and nothing says where its files are now.
		expect(
			await chatMachineWork(world().machines, { ...own, ref: null }),
		).toEqual(unknown);
	});
	it("a chat that never ran in the cloud has no machine to look at", async () => {
		const w = world();
		expect(
			await chatMachineWork(w.machines, {
				...own,
				ref: null,
				ranInCloud: false,
			}),
		).toEqual({ ok: true });
		expect(w.calls).toEqual([]);
	});
});

describe("before a chat goes to the cloud again", () => {
	it("its old machine goes, after a clean check", async () => {
		const w = world();
		expect(await removeChatMachine(w.machines, own)).toEqual({ ok: true });
		expect(w.calls).toEqual(["start vm-1", "check vm-1", "destroy vm-1"]);
	});
	it("the machine of a chat that is in the cloud is never touched: the server refuses that move by itself", async () => {
		const w = world();
		expect(
			await removeChatMachine(w.machines, { ...own, onComputer: false }),
		).toEqual({ ok: true });
		expect(w.calls).toEqual([]);
	});
	it("nothing is deleted while it holds work, or when the check fails", async () => {
		for (const w of [
			world([WORK]),
			world([new Error("timed out")]),
			world(["cut sho"]),
			world([], new Error("paused and will not start")),
		]) {
			expect((await removeChatMachine(w.machines, own)).ok).toBe(false);
			expect(w.calls.some((call) => call.startsWith("destroy"))).toBe(false);
		}
	});
	it("a machine that is not this chat's by name, or that another chat holds, is not touched", async () => {
		for (const other of [
			{ ...own, named: false },
			{ ...own, shared: true },
		]) {
			const w = world();
			expect(await removeChatMachine(w.machines, other)).toEqual({
				ok: false,
				found: [],
			});
			expect(w.calls).toEqual([]);
		}
	});
	it("a delete that fails stops the move", async () => {
		const w = world([CLEAN], undefined, new Error("503"));
		expect(await removeChatMachine(w.machines, own)).toEqual({
			ok: false,
			found: [],
		});
	});
	it("a machine the provider itself says no longer exists needs no delete: a move that stopped after it can go on", async () => {
		const w = world([], gone, undefined, true);
		expect(await removeChatMachine(w.machines, own)).toEqual({ ok: true });
		expect(w.calls).toEqual(["start vm-1", "ask vm-1"]);
	});
	it("a machine that only looks gone stops the move", async () => {
		for (const message of [
			"VM vm-1 not found",
			"404",
			"The host was deleted",
			"unknown vm",
		])
			for (const provider of [false, new Error("unreachable")]) {
				const w = world([], new Error(message), undefined, provider);
				expect(await removeChatMachine(w.machines, own)).toEqual({
					ok: false,
					found: [],
				});
			}
		// A provider that cannot be asked says nothing.
		const w = world([], gone);
		expect(
			await removeChatMachine(
				{ ...(w.machines as object), confirmedGone: undefined } as never,
				own,
			),
		).toEqual({ ok: false, found: [] });
	});
	it("a check that fails on a machine that starts is never settled by asking", async () => {
		const w = world([new Error("404 not found")], undefined, undefined, true);
		expect((await removeChatMachine(w.machines, own)).ok).toBe(false);
		expect(w.calls).toEqual(["start vm-1", "check vm-1"]);
	});
	it("no machine, nothing to do", async () => {
		const w = world();
		expect(await removeChatMachine(w.machines, { ...own, ref: null })).toEqual({
			ok: true,
		});
		expect(await removeChatMachine(w.machines, null)).toEqual({ ok: true });
		expect(w.calls).toEqual([]);
	});
});
