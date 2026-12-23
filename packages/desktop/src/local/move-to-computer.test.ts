import { describe, expect, it } from "vitest";
import type {
	DeviceMoveAnswer,
	DeviceMoveRequest,
} from "../../../../src/domain/turn-box-protocol.ts";
import { finishReturns, moveCloudChatToComputer } from "./move-to-computer.ts";
import type { AdoptedCloudChat } from "./store-chats/store.ts";

/**
 * Move to computer for a local-only user (docs/design/local-only-chats.md, 4.6):
 * read the cloud chat whole, bring its branch, write the local copy, and only
 * then ask the server to let it go. Whatever stops it, one usable chat is left:
 * the cloud's until the server let it go, this computer's from then on.
 */
const CHAT = "11111111-1111-4111-8111-111111111111";
const item = (id: string) => ({ kind: "userMessage", id, text: id });

function world(over: { total?: number; pageSize?: number } = {}) {
	const total = over.total ?? 3;
	const size = over.pageSize ?? 2;
	const all = Array.from({ length: total }, (_, i) => item(`i${i}`));
	const steps: string[] = [];
	const state = {
		written: null as null | { items: unknown[]; branch: string | null },
		revs: ["7"] as (string | undefined)[],
		readAnswer: null as null | DeviceMoveAnswer,
		returnAnswer: { ok: true } as DeviceMoveAnswer | Error,
		adopted: { written: true } as AdoptedCloudChat | Error,
		files: { branch: "ytimesy/here" } as { branch: string } | Error,
		/** What the store says of the chat: the cloud's, on its way, or here. */
		place: "cloud" as "cloud" | "returning" | "here",
	};
	const client = {
		move: async (request: DeviceMoveRequest): Promise<DeviceMoveAnswer> => {
			if (request.op === "read") {
				steps.push(`read ${request.from}`);
				if (state.readAnswer) return state.readAnswer;
				const rev = state.revs.length > 1 ? state.revs.shift() : state.revs[0];
				return {
					ok: true,
					title: "In cloud",
					branch: "ytimesy/c1",
					repository: "alice/app",
					total,
					rev,
					items: all
						.slice(request.from, request.from + size)
						.map((value, i) => ({ position: request.from + i, item: value })),
				};
			}
			if (request.op === "return") {
				steps.push(`return ${request.rev}`);
				if (state.returnAnswer instanceof Error) throw state.returnAnswer;
				return state.returnAnswer;
			}
			throw new Error(`unexpected ${request.op}`);
		},
	};
	const store = {
		adoptCloudChat: (input: {
			items: readonly unknown[];
			branch: string | null;
			rev?: string;
		}) => {
			steps.push(`write ${input.rev}`);
			if (state.adopted instanceof Error) throw state.adopted;
			if (state.adopted.written) {
				state.written = { items: [...input.items], branch: input.branch };
				state.place = "returning";
			}
			return state.adopted;
		},
		settleReturn: (_chatId: string, letGo: boolean) => {
			steps.push(`settle ${letGo}`);
			state.place = letGo ? "here" : "cloud";
		},
		returningChats: () =>
			state.place === "returning" ? [{ chatId: CHAT, rev: "7" }] : [],
	};
	const files = async (branch: string) => {
		steps.push(`files ${branch}`);
		if (state.files instanceof Error) throw state.files;
		return state.files;
	};
	const forgetSession = () => steps.push("forget session");
	return { client, store, files, forgetSession, steps, state, all };
}
type World = ReturnType<typeof world>;
const run = (w: World) =>
	moveCloudChatToComputer({
		client: w.client,
		store: w.store as never,
		bringBranch: w.files,
		forgetSession: w.forgetSession,
		chatId: CHAT,
		folder: "/work/app",
	});
const later = (w: World) =>
	finishReturns({
		client: w.client,
		store: w.store as never,
		forgetSession: w.forgetSession,
	});

describe("moving a cloud chat to this computer", () => {
	it("reads every page, brings the branch, writes the chat whole, and only then asks the server to let it go", async () => {
		const w = world({ total: 5, pageSize: 2 });
		expect(await run(w)).toEqual({
			ok: true,
			items: 5,
			branch: "ytimesy/here",
		});
		expect(w.state.written).toEqual({ items: w.all, branch: "ytimesy/here" });
		expect(w.steps).toEqual([
			"read 0",
			"read 2",
			"read 4",
			"files ytimesy/c1",
			"write 7",
			"return 7",
			"settle true",
		]);
		expect(w.state.place).toBe("here");
	});

	it("changes nothing when the cloud refuses to hand the chat over, with its reason", async () => {
		const w = world();
		w.state.readAnswer = {
			ok: false,
			code: "machine",
			message: "Its cloud machine has work that is nowhere else: 1 new file.",
		};
		expect(await run(w)).toEqual({
			ok: false,
			message: "Its cloud machine has work that is nowhere else: 1 new file.",
		});
		expect(w.steps).toEqual(["read 0"]);
	});

	it("changes nothing when the chat changed between two pages, or the server gives no revision", async () => {
		for (const revs of [["7", "8"], [undefined]]) {
			const w = world();
			w.state.revs = revs;
			expect(await run(w)).toMatchObject({ ok: false });
			expect(w.steps.every((step) => step.startsWith("read"))).toBe(true);
		}
	});

	it("changes nothing when the branch cannot come: uncommitted changes, or work on both sides", async () => {
		const w = world();
		w.state.files = new Error(
			"This chat's worktree has uncommitted changes the cloud's work would overwrite. Commit or discard them first.",
		);
		expect(await run(w)).toEqual({
			ok: false,
			message:
				"This chat's worktree has uncommitted changes the cloud's work would overwrite. Commit or discard them first.",
		});
		expect(w.state.place).toBe("cloud");
		expect(w.steps.at(-1)).toBe("files ytimesy/c1");
	});

	it("leaves the chat in the cloud when this computer cannot take it, and says why", async () => {
		for (const [adopted, says] of [
			[new Error("disk full"), /could not write/],
			[{ written: false, reason: "here" }, /already has this chat/],
			[{ written: false, reason: "unsent" }, /still on its way/],
			[{ written: false, reason: "waiting" }, /waiting/],
		] as const) {
			const w = world();
			w.state.adopted = adopted as never;
			const answer = await run(w);
			expect(answer).toMatchObject({ ok: false });
			expect((answer as { message: string }).message).toMatch(says);
			expect(w.state.place).toBe("cloud");
			expect(w.steps.some((step) => step.startsWith("return"))).toBe(false);
		}
	});

	it("leaves the chat in the cloud when the server does not let it go", async () => {
		const w = world();
		w.state.returnAnswer = {
			ok: false,
			code: "changed",
			message: "The chat changed in the cloud while it was moving.",
		};
		expect(await run(w)).toEqual({
			ok: false,
			message: "The chat changed in the cloud while it was moving.",
		});
		expect(w.state.place).toBe("cloud");
	});

	it("starts Claude Code's session again only when the cloud added to the chat", async () => {
		const w = world();
		await run(w);
		expect(w.steps).not.toContain("forget session");
		const more = world();
		more.state.adopted = { written: true, cloudAdded: true };
		await run(more);
		// Before the chat can be used here.
		expect(more.steps.indexOf("forget session")).toBeGreaterThan(-1);
		expect(more.steps.indexOf("forget session")).toBeLessThan(
			more.steps.indexOf("settle true"),
		);
	});

	it("says when this computer's old copy was kept aside", async () => {
		const w = world();
		w.state.adopted = { written: true, keptAside: "other" };
		expect(await run(w)).toMatchObject({ ok: true, keptAside: "other" });
	});

	it("an answer that never came is finished later, once, with the same revision", async () => {
		const w = world();
		w.state.returnAnswer = new Error("offline");
		const answer = await run(w);
		expect(answer).toMatchObject({ ok: false });
		expect((answer as { message: string }).message).toMatch(/finishes by/);
		expect(w.state.place).toBe("returning");
		await later(w);
		expect(w.state.place).toBe("returning");
		w.state.returnAnswer = { ok: true };
		await later(w);
		expect(w.state.place).toBe("here");
		expect(w.steps.filter((step) => step === "return 7")).toHaveLength(3);
		await later(w);
		expect(w.steps.filter((step) => step === "return 7")).toHaveLength(3);
	});

	it("a stop right after the copy was written does not leave Claude Code its old session", async () => {
		const w = world();
		w.state.place = "returning";
		await later(w);
		expect(w.steps.indexOf("forget session")).toBeGreaterThan(-1);
		expect(w.steps.indexOf("forget session")).toBeLessThan(
			w.steps.indexOf("settle true"),
		);
	});

	it("a chat that went on in the cloud meanwhile stays there", async () => {
		const w = world();
		w.state.place = "returning";
		w.state.returnAnswer = { ok: false, code: "changed", message: "x" };
		await later(w);
		expect(w.state.place).toBe("cloud");
	});

	it("a later try the server cannot decide now (it works, its machine cannot be checked) is tried again", async () => {
		for (const code of ["running", "machine"] as const) {
			const w = world();
			w.state.place = "returning";
			w.state.returnAnswer = { ok: false, code, message: "x" };
			await later(w);
			expect(w.state.place).toBe("returning");
		}
	});
});
