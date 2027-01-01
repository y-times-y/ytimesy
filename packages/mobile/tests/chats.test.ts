import { describe, expect, it } from "vitest";
import { type Chat, crewSummary, elapsed, isRunning, isUnread, listedChats, notedChat, withSeen } from "@/lib/chats";
import { harnessOf, modelSections, sendBlocker } from "@/lib/models";

const chat = (id: string, more: Partial<Chat> = {}): Chat => ({ id, projectId: "p", title: id, turnStatus: "completed", updatedAt: "2026-12-24T10:00:00Z", ...more });
const at = Date.parse("2026-12-24T10:00:00Z");

describe("chats", () => {
	it("is working while its helpers work, and its own ended turn is no helper", () => {
		const since = "2026-12-24T09:59:00Z";
		expect(isRunning(chat("a", { workingSince: since }))).toBe(true);
		expect(isRunning(chat("a"))).toBe(false);
		const ended = notedChat(chat("a", { turnStatus: "running", workingSince: since }), { turnStatus: "completed" });
		expect(isRunning(ended)).toBe(false);
		// Read again while a helper works: the list's word stands.
		expect(isRunning(notedChat(chat("a", { workingSince: since }), { turnStatus: "completed" }))).toBe(true);
	});
	it("lists the newest first, without unused ones", () => {
		expect(listedChats([chat("old", { updatedAt: "2026-12-23T10:00:00Z" }), chat("empty", { unused: true }), chat("new")]).map(({ id }) => id)).toEqual(["new", "old"]);
	});
	it("is unread until opened, and only for replies after the first run", () => {
		const seen = { since: at - 1, at: {} };
		expect(isUnread(chat("a"), seen)).toBe(true);
		expect(isUnread(chat("a"), { since: at + 1, at: {} })).toBe(false);
		expect(isUnread(chat("a"), withSeen(seen, chat("a"), [chat("a")]))).toBe(false);
	});
	it("forgets the marks of chats that are gone", () => {
		expect(Object.keys(withSeen({ since: 0, at: { gone: 1 } }, chat("a"), [chat("a")]).at)).toEqual(["a"]);
	});
	it("sums up a Super agent's threads", () => {
		expect(crewSummary([])).toBe("No threads yet");
		expect(crewSummary([chat("a")])).toBe("All idle · 1 thread");
		expect(crewSummary([chat("a", { turnStatus: "running" }), chat("b", { waitingOn: "question" })])).toBe("1 working · 1 needs you");
	});
	it("reads elapsed time", () => {
		expect(["2026-12-24T09:59:48Z", "2026-12-24T09:58:48Z", "2026-12-24T08:55:00Z", "2026-12-24T11:00:00Z"].map((since) => elapsed(since, at))).toEqual(["12s", "1m 12s", "1h 5m", "0s"]);
	});
});

describe("models", () => {
	it("puts plans before keys, and a key's models under their maker", () => {
		const model = (id: string) => ({ id, label: id }) as Parameters<typeof modelSections>[0][number];
		expect(modelSections([model("gpt-6.1-sol")], [model("api/k/x-ai%2Fgrok-4.7"), model("claude-code/opus")]).map(({ title, caption }) => `${title}, ${caption}`)).toEqual(["ChatGPT, Your plan", "Claude, Your plan", "xAI, Your API key"]);
	});
	it("knows a model's runtime by its id", () => {
		expect([harnessOf("gpt-6.1-sol"), harnessOf("claude-code/opus")]).toEqual(["codex", "api"]);
	});
	it("lets a model from another source send, but nothing without GitHub", () => {
		const claude = { id: "claude-code/opus", label: "Opus" } as Parameters<typeof modelSections>[0][number];
		const sections = modelSections([], [claude]);
		const asked = { canSend: false, model: claude, sections, modelsRead: true };
		expect(sendBlocker({ ...asked, blockers: ["no_model"] })).toBeNull();
		expect(sendBlocker({ ...asked, blockers: ["no_model", "github"] })).toBe("github");
		expect(sendBlocker({ ...asked, model: undefined, sections: [], blockers: ["no_model"] })).toBe("no_model");
		// The server names no reason for a first message without any plan.
		const nothing = { canSend: false, model: undefined, sections: [], blockers: [] };
		expect(sendBlocker({ ...nothing, modelsRead: true })).toBe("no_model");
		expect(sendBlocker({ ...nothing, modelsRead: false })).toBeNull();
	});
});

describe("a thread's label", () => {
	it("is the project's name on a computer, which numbers no threads", async () => {
		const { chatLabel } = await import("@/lib/chats");
		const chat = { id: "c0c0c0c0", projectId: "shop", title: "Speed", turnStatus: "idle", threadNumber: 2 } as const;
		expect(chatLabel("shop", chat)).toBe("shop-2");
		expect(chatLabel("shop", { ...chat, deviceId: "mac" })).toBe("shop");
	});
});
