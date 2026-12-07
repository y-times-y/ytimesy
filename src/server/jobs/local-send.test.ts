import { describe, expect, it } from "vitest";
import { localRouteId } from "../../domain/local-route";
import { settledTurnItems } from "../../domain/turn-end";
import {
	createPortCache,
	localSendDeclined,
	localTurnSettings,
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
