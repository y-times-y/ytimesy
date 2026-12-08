import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prepareFirstSend } from "../../../../src/domain/first-send-folder.ts";
import { allowChatFolder } from "./allow-chat-folder.ts";
import { chatFolderStatus } from "./choose-chat-folder.ts";
import { folderIsPicked } from "./folder-key.ts";
import { type Cipher, LocalChatsStore } from "./store.ts";
import { listChats } from "./store-chats/chat-reads.ts";
import { ChatStore } from "./store-chats/store.ts";

// A session whose folder sits under a symlinked PARENT, through the real import and the first
// message: the allowed list holds one spelling and the chat's folder the other, both ways.
const cipher: Cipher = {
	encrypt: async (plain) => `sealed:${Buffer.from(plain).toString("base64")}`,
	decrypt: async (sealed) =>
		Buffer.from(sealed.replace(/^sealed:/, ""), "base64").toString("utf8"),
};
const CHAT = "11111111-1111-4111-8111-111111111111";

let root: string;
let real: string;
let link: string;
let settings: LocalChatsStore;
let chats: ChatStore;
beforeEach(async () => {
	root = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "yt-imp-link-")),
	);
	real = path.join(root, "real-parent");
	link = path.join(root, "linked-parent");
	fs.mkdirSync(path.join(real, "proj"), { recursive: true });
	fs.symlinkSync(real, link);
	settings = await LocalChatsStore.open(root, cipher);
	chats = ChatStore.open(path.join(root), Buffer.alloc(32, 5));
});
afterEach(() => {
	chats.close();
	fs.rmSync(root, { recursive: true, force: true });
});

function importWithFolder(folder: string) {
	chats.importStubs([
		{
			chatId: CHAT,
			sessionKey: "abc",
			title: "A session",
			source: "Claude Code",
			folder,
			originalUpdatedAt: 1_700_000_000_000,
		},
	]);
}

describe.each([
	{
		name: "allowed holds the link spelling, the chat the real one",
		picked: "link",
		chat: "real",
	},
	{
		name: "allowed holds the real spelling, the chat the link one",
		picked: "real",
		chat: "link",
	},
	{ name: "both the link spelling", picked: "link", chat: "link" },
])("$name", ({ picked, chat }) => {
	const spell = (which: string) =>
		path.join(which === "link" ? link : real, "proj");

	it("the runner's check passes for the chat's folder", () => {
		const stored = settings.addFolder(spell(picked));
		importWithFolder(spell(chat));
		const folder = chats.chatInfo(CHAT)?.meta?.folder as string;
		expect(folderIsPicked([stored], folder)).toBe(true);
		expect(settings.allowedFolder(folder)).toBe(stored);
		expect(
			chatFolderStatus(
				folder,
				(f) => settings.allowedFolder(f),
				(f) => fs.existsSync(f),
			),
		).toBe("allowed");
	});

	it("the first message allows the import's folder once, and the page then finds it ready", async () => {
		importWithFolder(spell(chat));
		const allowedNow = () => settings.folders();
		const result = await allowChatFolder({
			chatId: CHAT,
			withoutFiles: false,
			listChats: async () => listChats(chats),
			addFolder: (f) => settings.addFolder(f),
			scratchRoot: path.join(root, "scratch"),
			access: async () => null,
		});
		expect(result.ok).toBe(true);
		expect(folderIsPicked(allowedNow(), spell(chat))).toBe(true);
		const step = await prepareFirstSend({
			chatId: CHAT,
			folder: spell(chat),
			allowed: allowedNow(),
			allow: async () => ({ ok: true as const, folder: spell(chat) }),
		});
		expect(step.kind).toBe("ready");
		// Picked in the other spelling first, then the first message: still one allowed folder.
		settings.addFolder(spell(picked));
		expect(settings.folders()).toHaveLength(1);
	});

	it("the chat list names the folder under the picked spelling", () => {
		const stored = settings.addFolder(spell(picked));
		importWithFolder(spell(chat));
		const list = listChats(chats, settings.folders());
		if (!("chats" in list)) throw new Error("no list");
		expect(list.chats.find((c) => c.id === CHAT)?.folder).toBeTruthy();
		expect(
			folderIsPicked(
				[stored],
				list.chats.find((c) => c.id === CHAT)?.folder ?? "",
			),
		).toBe(true);
	});
});
