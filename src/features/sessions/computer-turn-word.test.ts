import { expect, it } from "vitest";
import { createComputerTurns } from "#/domain/computer-turns";
import { createLocalSessionSource } from "./local-session-source";

// The store's word on a turn (computer-turns.ts) is told by every read of the
// store, before the page judges the view that read brought.
function computer() {
	let at = 0;
	const state = {
		list: "running",
		page: "running",
		answers: true,
		holds: true,
		moved: false,
	};
	const turns = createComputerTurns(() => at);
	const source = createLocalSessionSource({
		now: () => at,
		turns,
		bridge: {
			list: async () =>
				state.answers
					? {
							available: true,
							chats: [
								{
									id: "a",
									title: null,
									state: state.list,
									updatedAt: 0,
									itemsRev: 0,
									complete: true,
									...(state.moved ? { movedToCloud: true } : {}),
								},
							],
						}
					: { available: false },
			page: async () =>
				state.holds
					? {
							local: true,
							chatId: "a",
							items: [],
							hasOlderItems: false,
							pageFound: true,
							token: { rev: 0, count: 0 },
							turnStatus: state.page,
							fields: null,
						}
					: { local: false, reason: "absent" },
			rememberView: async () => undefined,
		} as never,
		server: {
			session: async () => ({
				agentSessionId: "a",
				items: [],
				turnStatus: "idle",
			}),
			queued: async () => [],
		} as never,
	});
	const read = async () => {
		at += 5_000;
		return source.session({ sessionId: "a", projectId: "p" });
	};
	return { state, turns, read };
}

it("a missed read answered by the server leaves the store's word standing", async () => {
	const { state, turns, read } = computer();
	await read();
	expect(turns.of("a")).toBe("running");
	state.holds = false;
	expect((await read()).turnStatus).toBe("idle");
	expect(turns.of("a")).toBe("running");
});

it("the read that says the turn ended has already changed the word", async () => {
	const { state, turns, read } = computer();
	await read();
	state.page = "completed";
	expect((await read()).turnStatus).toBe("completed");
	expect(turns.of("a")).toBe("ended");
});

it("a computer that does not answer, or a chat that moved, has no word", async () => {
	const { state, turns, read } = computer();
	await read();
	state.answers = false;
	await read();
	expect(turns.of("a"), "gone").toBeUndefined();
	state.answers = true;
	await read();
	expect(turns.of("a")).toBe("running");
	state.moved = true;
	state.holds = false;
	await read();
	expect(turns.of("a"), "moved").toBeUndefined();
});
