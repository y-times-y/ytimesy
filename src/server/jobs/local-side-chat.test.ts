import { expect, it } from "vitest";
import { localRouteId } from "#/domain/local-route";
import type { SessionItem } from "#/domain/session-item";
import { isSideChat, localSideChatId } from "#/domain/side-chat";
import { localOnlyPorts } from "./local-only-ports";
import { type LocalSendDeps, startLocalSend } from "./local-send";

const MAIN = "abcdef12-0000-4000-8000-00000000000a";
const SIDE = localSideChatId(MAIN);

it("a chat has one side chat, whose id is a chat id of its own", () => {
	expect(SIDE).toMatch(
		/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
	);
	expect(SIDE).not.toBe(MAIN);
	expect(localSideChatId(MAIN)).toBe(SIDE);
});

/** Sends "What is Main doing?" to the side chat; what the turn was given. */
async function sendSide(held: boolean) {
	let seeded: { messages: { content: unknown }[]; items: SessionItem[] } = {
		messages: [],
		items: [],
	};
	let placed: unknown;
	const result = await startLocalSend(
		{
			userId: "u",
			client: {} as never,
			lastRoute: () => undefined,
			refused: () => undefined,
			run: async () => undefined,
			store: {
				chat: () => (held ? { state: "idle", incomplete: false } : null),
				messages: () => (held ? [{ role: "user", content: "before" }] : null),
				lastTurn: () => (held ? { state: "completed" } : null),
				localOnly: () => held,
				discardTurn: () => undefined,
				sideOf: () => (held ? MAIN : null),
				items: (chatId) =>
					chatId === MAIN
						? [
								{
									kind: "userMessage",
									id: "m",
									text: "Fix the cart",
								} as unknown as SessionItem,
							]
						: [],
			},
			localOnly: {
				// The mode off: Main is held here alone all the same.
				mode: false,
				session: (_identity, placement) => {
					placed = placement;
					return {
						seedHistory: (history: typeof seeded) => {
							seeded = history;
						},
						wasStopped: () => false,
					} as never;
				},
			},
		} satisfies LocalSendDeps,
		{
			chatId: SIDE,
			text: "What is Main doing?",
			sentBy: "person",
			modelId: localRouteId("claude-code", "haiku"),
			clientTurnId: "t1",
			...(held
				? {}
				: { newChat: { projectId: "p", folder: "/work", sideOf: MAIN } }),
		},
	);
	return { result, seeded, placed };
}

it.each([false, true])(
	"its model reads Main as it is now, the person sees their own words (chat there already: %s)",
	async (held) => {
		const { result, seeded, placed } = await sendSide(held);
		expect(result).toMatchObject({ started: true });
		expect(seeded.messages.at(-1)?.content).toContain("User: Fix the cart");
		expect(seeded.messages.at(-1)?.content).toContain("What is Main doing?");
		expect(seeded.items).toMatchObject([{ text: "What is Main doing?" }]);
		if (!held) expect(placed).toMatchObject({ sideOf: MAIN });
	},
);

it("its turn knows it is a side chat in Main's checkout, and whether Main works", async () => {
	const port = localOnlyPorts({
		userId: "u",
		chatId: SIDE,
		facts: () => ({
			folder: "/work",
			projectId: "p",
			title: null,
			side: { parentId: MAIN, parentTurnStatus: "running" },
		}),
	});
	const own = (await port("sessionMetadata", { sessionId: SIDE })) as {
		agentBudget: { sideChat?: true };
	};
	expect(own).toMatchObject({
		id: SIDE,
		parentSessionId: MAIN,
		taskPlacement: "shared",
	});
	expect(isSideChat(own)).toBe(true);
	expect(await port("sessionMetadata", { sessionId: MAIN })).toMatchObject({
		id: MAIN,
		parentSessionId: null,
		turnStatus: "running",
	});
});
