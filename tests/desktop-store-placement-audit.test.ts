import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ChatStore } from "../packages/desktop/src/local/store-chats/store";
import { auditPlacement } from "../scripts/desktop-store-placement-audit";

let dir: string;
const KEY = crypto.randomBytes(32);
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-placement-audit-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function chat(store: ChatStore, meta: Record<string, unknown> | null) {
	const chatId = crypto.randomUUID();
	const item = { kind: "userMessage", id: `${chatId}-u`, text: "secret words" };
	store.receiveTurn({
		chatId,
		turnId: `${chatId}-t`,
		epoch: "seed",
		fromId: item.id,
		items: [item] as never,
		messages: [{ role: "user", content: item.text }],
		messagesFrom: 0,
	});
	store.finalizeTurn({
		chatId,
		turnId: `${chatId}-t`,
		state: "completed",
		fromId: item.id,
		items: [item] as never,
	});
	if (meta) store.setChatMeta(chatId, meta as never);
	return chatId;
}

/** Every file of the store and its bytes. */
function snapshot() {
	return Object.fromEntries(
		fs
			.readdirSync(dir, { recursive: true })
			.map(String)
			.filter((name) => fs.statSync(path.join(dir, name)).isFile())
			.map((name) => [
				name,
				crypto
					.createHash("sha256")
					.update(fs.readFileSync(path.join(dir, name)))
					.digest("hex"),
			]),
	);
}

it("counts each chat's row place against where its last turn ran, and writes nothing", () => {
	const store = ChatStore.open(dir, KEY);
	const project = store.addLocalProject(path.join(dir, "code", "shop-app"));
	const local = "local/anthropic/claude-test";
	chat(store, {
		localOnly: true,
		placedProject: project.id,
		route: { modelId: local, revision: "1" },
	});
	// The disagreement: the row says the computer, the last turn ran in the cloud.
	chat(store, {
		localOnly: true,
		projectId: project.id,
		route: { modelId: "openai/gpt-test", revision: "1" },
	});
	chat(store, { importedFrom: "claude-code" });
	chat(store, {
		movedToCloud: true,
		projectId: "p1",
		route: { modelId: local, revision: "1" },
	});
	// An older chat: no meta at all.
	chat(store, null);
	store.close();
	const before = snapshot();

	const audit = auditPlacement(dir, KEY.toString("hex"));

	expect(audit).toEqual({
		chats: 5,
		unreadable: 0,
		superAgents: 1,
		pairs: {
			"computer/computer": 1,
			"computer/cloud": 1,
			"computer-imported/no-route": 1,
			"cloud-moved/computer": 1,
			"server-decides/no-route": 1,
		},
		disagree: 1,
		withoutProjectId: 3,
		placedProjectNotLocalOnly: 0,
	});
	expect(snapshot(), "nothing in the store directory changed").toEqual(before);
	// Counts only: no id, title, folder or text in what it returns.
	expect(JSON.stringify(audit)).not.toMatch(/secret|shop-app|claude-code/);
});

it("says the meta is unreadable with the wrong key, and refuses a key that is not 32 bytes of hex", () => {
	const store = ChatStore.open(dir, KEY);
	chat(store, { localOnly: true });
	store.close();
	const audit = auditPlacement(dir, crypto.randomBytes(32).toString("hex"));
	expect(audit.unreadable).toBe(1);
	expect(() => auditPlacement(dir, "abc")).toThrow("64 hex digits");
});
