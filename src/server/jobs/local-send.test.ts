import { describe, expect, it } from "vitest";
import { localRouteId } from "../../domain/local-route";
import { settledTurnItems } from "../../domain/turn-end";
import {
	chatSettled,
	createPortCache,
	localSendDeclined,
	localTurnSettings,
	runsLocalOnly,
} from "./local-send";

describe("the reads a local send does not wait for", () => {
	it("serves a read that does not change until its time is up, per chat", () => {
		let now = 0;
		const cache = createPortCache(() => now);
		const a = cache("chat-a", true);
		a.set("devicePlacement", {}, { folder: "/x" });
		expect(a.get("devicePlacement", {})).toEqual({ value: { folder: "/x" } });
		// Another chat never sees it.
		expect(cache("chat-b", true).get("devicePlacement", {})).toBeUndefined();
		now = 5 * 60_000 + 1;
		expect(a.get("devicePlacement", {})).toBeUndefined();
	});

	it("keeps the project's secrets only for a minute", () => {
		let now = 0;
		const a = createPortCache(() => now)("c", true);
		a.set("deviceProjectSecrets", {}, { secrets: [] });
		now = 59_000;
		expect(a.get("deviceProjectSecrets", {})).toBeDefined();
		now = 61_000;
		expect(a.get("deviceProjectSecrets", {})).toBeUndefined();
	});

	it("never keeps memory's recall, only its mode", () => {
		const a = createPortCache()("c", true);
		a.set("memory", { op: "parts", messages: [] }, { hits: ["secret"] });
		expect(a.get("memory", { op: "parts", messages: [] })).toBeUndefined();
		a.set("memory", { op: "init" }, null);
		expect(a.get("memory", { op: "init" })).toEqual({ value: null });
	});

	it("never keeps anything else (writes, the inbox beyond its short time, logins)", () => {
		const a = createPortCache()("c", true);
		for (const op of [
			"analytics",
			"codexAuth",
			"saveSessionDerivedValue",
			"commitTurn",
		]) {
			a.set(op, {}, 1);
			expect(a.get(op, {})).toBeUndefined();
		}
	});

	it("only records for a claimed turn, which never reads it", () => {
		const cache = createPortCache();
		const claimed = cache("c", false);
		claimed.set("devicePlacement", {}, { folder: "/x" });
		expect(claimed.get("devicePlacement", {})).toBeUndefined();
		expect(cache("c", true).get("devicePlacement", {})).toBeDefined();
	});
});

describe("a send to a chat the import made", () => {
	const store = (imported: boolean, lastTurn: unknown = undefined) =>
		({
			chat: () => ({ incomplete: false, state: "idle" }),
			lastTurn: () => lastTurn,
			messages: () => [{ role: "user", content: "hello" }],
			imported: () => imported,
		}) as never;
	const request = {
		sentBy: "person" as const,
		chatId: "c1",
		text: "and now this",
		modelId: localRouteId("codex", "gpt-6-luna"),
		clientTurnId: "t1",
		messageId: "m1",
	};
	const deps = (imported: boolean, lastTurn?: unknown) =>
		({ store: store(imported, lastTurn), lastRoute: () => null }) as never;

	it("starts on this computer: the import left no turn, and the chat has run on no route here yet", () => {
		expect(localSendDeclined(deps(true), request)).toBeNull();
	});
	it("still goes the server's way for a chat that is not imported and has no turn", () => {
		expect(localSendDeclined(deps(false), request)).toBe("no-local-copy");
	});
});

describe("which sends run local-only (no server record, no server call)", () => {
	const session = { session: () => ({}) as never };
	const request = {
		sentBy: "person" as const,
		chatId: "c1",
		text: "hello",
		modelId: localRouteId("anthropic", "claude-sonnet-5-5"),
		clientTurnId: "t1",
	};
	const store = (input: {
		chat?: { incomplete: boolean; state: string } | null;
		lastTurn?: { state: string } | null;
		imported?: boolean;
		localOnly?: boolean;
	}) =>
		({
			chat: () => input.chat ?? null,
			lastTurn: () => input.lastTurn ?? null,
			messages: () => [{ role: "user", content: "earlier" }],
			imported: () => input.imported ?? false,
			localOnly: () => input.localOnly ?? false,
		}) as never;
	const deps = (
		storeOf: ReturnType<typeof store>,
		on = true,
		lastRoute: unknown = null,
	) =>
		({
			store: storeOf,
			lastRoute: () => lastRoute,
			...(on ? { localOnly: session } : {}),
		}) as never;

	it("is never on without the mode: every send goes the way it always did", () => {
		const idle = { incomplete: false, state: "idle" };
		const brandNew = { ...request, newChat: { projectId: "p", folder: "/f" } };
		expect(runsLocalOnly(deps(store({}), false), brandNew)).toBe(false);
		expect(
			runsLocalOnly(
				deps(store({ chat: idle, localOnly: true }), false),
				request,
			),
		).toBe(false);
	});

	it("runs a new chat, a never-continued imported chat, and a chat a local-only turn ran", () => {
		const idle = { incomplete: false, state: "idle" };
		expect(
			runsLocalOnly(deps(store({})), {
				...request,
				newChat: { projectId: "p", folder: "/f" },
			}),
		).toBe(true);
		expect(
			runsLocalOnly(deps(store({ chat: idle, imported: true })), request),
		).toBe(true);
		expect(
			runsLocalOnly(
				deps(
					store({
						chat: idle,
						lastTurn: { state: "completed" },
						localOnly: true,
					}),
				),
				request,
			),
		).toBe(true);
	});

	it("leaves a chat the server already holds on the server's path", () => {
		const idle = { incomplete: false, state: "idle" };
		// A chat with an earlier turn and no local-only mark was registered before.
		expect(
			runsLocalOnly(
				deps(store({ chat: idle, lastTurn: { state: "completed" } })),
				request,
			),
		).toBe(false);
		// An existing chat is not new just because the send names a placement.
		expect(
			runsLocalOnly(
				deps(store({ chat: idle, lastTurn: { state: "completed" } })),
				{
					...request,
					newChat: { projectId: "p", folder: "/f" },
				},
			),
		).toBe(false);
	});

	it("runs Claude Code too, and continues after a failed turn or another model, because no server can", () => {
		const idle = { incomplete: false, state: "idle" };
		const claude = {
			...request,
			modelId: localRouteId("claude-code", "sonnet"),
		};
		const only = deps(
			store({ chat: idle, lastTurn: { state: "failed" }, localOnly: true }),
		);
		// Not declined as 'claude-code', 'no-local-copy' (failed) or 'route-changed'.
		expect(localSendDeclined(only, claude)).toBeNull();
		expect(localSendDeclined(only, request)).toBeNull();
		// The same chat without the mode goes the server's way for each of those.
		const without = deps(
			store({ chat: idle, lastTurn: { state: "failed" }, localOnly: true }),
			false,
		);
		expect(localSendDeclined(without, claude)).toBe("claude-code");
		expect(localSendDeclined(without, request)).toBe("no-local-copy");
	});

	it("a chat whose last turn failed is not mid-turn: the store marks the chat failed, and the next send still starts", () => {
		// What the store really holds after a failed turn (endTurn sets the chat to "failed").
		const failed = { incomplete: false, state: "failed" };
		const only = deps(
			store({ chat: failed, lastTurn: { state: "failed" }, localOnly: true }),
		);
		expect(localSendDeclined(only, request)).toBeNull();
		expect(chatSettled("failed")).toBe(true);
		expect(chatSettled("idle")).toBe(true);
		expect(chatSettled("running")).toBe(false);
		expect(chatSettled("interrupted")).toBe(false);
	});

	it("still declines a copy that is not whole or a chat that is mid-turn", () => {
		expect(
			localSendDeclined(
				deps(
					store({
						chat: { incomplete: true, state: "idle" },
						localOnly: true,
						lastTurn: { state: "completed" },
					}),
				),
				request,
			),
		).toBe("incomplete-copy");
		expect(
			localSendDeclined(
				deps(
					store({
						chat: { incomplete: false, state: "running" },
						localOnly: true,
					}),
				),
				request,
			),
		).toBe("turn-running");
	});
});

describe("the computer's own end time", () => {
	it("is kept when the server settles the same items again", () => {
		const items = [
			{ kind: "userMessage", id: "u", text: "x", timing: { startedAt: 1000 } },
			{ kind: "agentMessage", id: "a", text: "y" },
		] as never;
		const computer = settledTurnItems(items, 5000);
		const stamp = (list: ReturnType<typeof settledTurnItems>) =>
			(list[0] as { timing: { completedAt: number } }).timing.completedAt;
		expect(stamp(computer)).toBe(5000);
		// The server's own clock, later: the computer's value stays.
		expect(stamp(settledTurnItems(computer, 9000))).toBe(5000);
	});
});

describe("the settings a local turn carries", () => {
	it("holds the effort and the speed the composer chose", () => {
		expect(localTurnSettings({})).toEqual({});
		expect(localTurnSettings({ variant: "high" })).toEqual({
			reasoning: "high",
		});
		expect(localTurnSettings({ variant: "high", speed: "fast" })).toEqual({
			reasoning: "high",
			speed: "fast",
		});
		expect(localTurnSettings({ speed: "fast" })).toEqual({ speed: "fast" });
	});
});

describe("a chat only this computer holds, with the local-only mode off (the default)", () => {
	// The standalone session is always available; only the mode decides which
	// sends use it. An imported session has no server record, and a Claude Code
	// turn can only run here without one (the server's queue needs a record).
	const withMode = (mode: boolean) => ({
		session: () => ({}) as never,
		mode,
	});
	const idle = { incomplete: false, state: "idle" };
	const store = (input: {
		chat?: { incomplete: boolean; state: string } | null;
		lastTurn?: { state: string } | null;
		imported?: boolean;
		localOnly?: boolean;
	}) =>
		({
			chat: () => input.chat ?? null,
			lastTurn: () => input.lastTurn ?? null,
			messages: () => [{ role: "user", content: "earlier" }],
			imported: () => input.imported ?? false,
			localOnly: () => input.localOnly ?? false,
		}) as never;
	const deps = (storeOf: ReturnType<typeof store>, mode: boolean) =>
		({
			store: storeOf,
			lastRoute: () => null,
			localOnly: withMode(mode),
		}) as never;
	const claude = {
		sentBy: "person" as const,
		chatId: "c1",
		text: "hello",
		modelId: localRouteId("claude-code", "sonnet"),
		clientTurnId: "t1",
	};
	const gpt = {
		...claude,
		modelId: localRouteId("anthropic", "claude-sonnet-5-5"),
	};

	it("runs an imported session's first Claude Code message here, with no server record", () => {
		const imported = deps(store({ chat: idle, imported: true }), false);
		expect(runsLocalOnly(imported, claude)).toBe(true);
		expect(localSendDeclined(imported, claude)).toBeNull();
	});

	it("leaves an imported session's first message on another route on the way it always went", () => {
		const imported = deps(store({ chat: idle, imported: true }), false);
		expect(runsLocalOnly(imported, gpt)).toBe(false);
	});

	it("keeps every new chat on the server's path without the mode", () => {
		const brandNew = { ...claude, newChat: { projectId: "p", folder: "/f" } };
		expect(runsLocalOnly(deps(store({}), false), brandNew)).toBe(false);
	});

	it("continues a chat a standalone turn already ran, on any route, because no server holds it", () => {
		const ran = deps(
			store({ chat: idle, lastTurn: { state: "completed" }, localOnly: true }),
			false,
		);
		expect(runsLocalOnly(ran, claude)).toBe(true);
		expect(runsLocalOnly(ran, gpt)).toBe(true);
		expect(localSendDeclined(ran, claude)).toBeNull();
	});
});
