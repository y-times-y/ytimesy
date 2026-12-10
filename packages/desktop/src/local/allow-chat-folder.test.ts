import { describe, expect, it, vi } from "vitest";
import { allowChatFolder } from "./allow-chat-folder.ts";
import type { ChatFolderCheck } from "./chat-folder.ts";
import type { EnsureFolderResult } from "./ensure-chat-folder.ts";

const imported = (id: string, folder?: string) => ({
	id,
	folder,
	imported: { from: "Codex", originalUpdatedAt: 1 },
});

function setup(
	entries: object[],
	check: (folder: string) => ChatFolderCheck = (folder) => ({
		ok: true,
		folder,
	}),
	access: () => Promise<{ message: string } | null | undefined> = async () =>
		null,
	ensure?: (folder: string) => EnsureFolderResult,
) {
	const added: string[] = [];
	const made: string[] = [];
	return {
		added,
		made,
		run: (input: { chatId: string; withoutFiles?: boolean }) =>
			allowChatFolder({
				chatId: input.chatId,
				withoutFiles: input.withoutFiles ?? false,
				listChats: async () => ({ available: true, chats: entries }),
				addFolder: (folder) => {
					added.push(folder);
					return folder;
				},
				scratchRoot: "/data/no-folder",
				makeDirectory: (directory) => made.push(directory),
				check,
				access,
				...(ensure ? { ensure } : {}),
			}),
	};
}

describe("allowChatFolder", () => {
	it("allows the folder of an imported chat, read from the store by id", async () => {
		const t = setup([imported("c1", "/w/api")]);
		expect(await t.run({ chatId: "c1" })).toEqual({
			ok: true,
			folder: "/w/api",
		});
		expect(t.added).toEqual(["/w/api"]);
	});

	it("allows nothing for a chat that is not an imported one", async () => {
		const t = setup([{ id: "c2", folder: "/w/api" }]);
		expect(await t.run({ chatId: "c2" })).toMatchObject({
			ok: false,
			reason: "missing",
		});
		expect(await t.run({ chatId: "nope" })).toMatchObject({ ok: false });
		expect(t.added).toEqual([]);
	});

	it("allows nothing when the store is not available", async () => {
		const result = await allowChatFolder({
			chatId: "c1",
			withoutFiles: false,
			listChats: async () => ({ available: false }),
			addFolder: vi.fn(),
			scratchRoot: "/x",
			makeDirectory: vi.fn(),
			check: (folder) => ({ ok: true, folder }),
			access: async () => null,
		});
		expect(result).toMatchObject({ ok: false });
	});

	it("allows nothing for a folder that is gone or too broad", async () => {
		const t = setup([imported("c1", "/Users/ada")], () => ({
			ok: false,
			reason: "home",
			message: "Your home folder is too broad to work in.",
		}));
		expect(await t.run({ chatId: "c1" })).toEqual({
			ok: false,
			reason: "home",
			message: "Your home folder is too broad to work in.",
		});
		expect(t.added).toEqual([]);
	});

	it("makes a folder that is gone, then allows it, and says a short line when it cannot", async () => {
		let there = false;
		const check = (folder: string): ChatFolderCheck =>
			there
				? { ok: true, folder }
				: { ok: false, reason: "missing", message: "This folder is gone." };
		const made = setup(
			[imported("c1", "/Users/ada/gone")],
			check,
			undefined,
			(folder) => {
				there = true;
				return { ok: true, folder, created: true, fallback: false };
			},
		);
		expect(await made.run({ chatId: "c1" })).toEqual({
			ok: true,
			folder: "/Users/ada/gone",
		});
		expect(made.added).toEqual(["/Users/ada/gone"]);
		there = false;
		const failed = setup(
			[imported("c1", "/Users/ada/gone")],
			check,
			undefined,
			() => ({
				ok: false,
				message: "Could not create gone.",
			}),
		);
		expect(await failed.run({ chatId: "c1" })).toEqual({
			ok: false,
			reason: "missing",
			message: "Could not create gone.",
		});
		expect(failed.added).toEqual([]);
	});

	it("allows nothing while the system's own permission is missing, and says so", async () => {
		const t = setup(
			[imported("c1", "/Users/ada/Documents/x")],
			(folder) => ({ ok: true, folder }),
			async () => ({ message: "ytimesy needs access to this folder." }),
		);
		expect(await t.run({ chatId: "c1" })).toEqual({
			ok: false,
			reason: "unreadable",
			message: "ytimesy needs access to this folder.",
		});
		expect(t.added).toEqual([]);
	});

	it("without files: allows the app's own empty folder", async () => {
		const t = setup([imported("c1", "/w/gone")]);
		expect(await t.run({ chatId: "c1", withoutFiles: true })).toEqual({
			ok: true,
			folder: "/data/no-folder",
		});
		expect(t.made).toEqual(["/data/no-folder"]);
		expect(t.added).toEqual(["/data/no-folder"]);
	});
});
