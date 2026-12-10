import { describe, expect, it, vi } from "vitest";
import {
	desktopErrorView,
	FOLDER_GONE,
	FOLDER_NOT_SET_UP,
} from "#/domain/desktop-errors";
import {
	chooseChatFolderAgain,
	ensureChatFolder,
	type FolderRecoveryBridge,
} from "./chat-folder-recovery";

const SESSION = "abcdef12-0000-4000-8000-000000000000";
const FOLDER = "/Users/a/code/app";

function bridge(overrides: Partial<FolderRecoveryBridge> = {}) {
	return {
		chatFolderStatus: vi.fn(async () => "allowed" as const),
		allowChatFolder: vi.fn(async () => ({
			ok: false as const,
			reason: "missing" as const,
			message: "This chat has no folder.",
		})),
		chooseChatFolder: vi.fn(async () => ({ status: "canceled" as const })),
		...overrides,
	} satisfies FolderRecoveryBridge;
}

describe("making sure the chat's folder is usable before a move", () => {
	it("does nothing when the folder is already allowed", async () => {
		const local = bridge();
		await ensureChatFolder(local, FOLDER, SESSION);
		expect(local.allowChatFolder).not.toHaveBeenCalled();
	});

	it("allows the folder of an imported chat from the app's own store, then goes on", async () => {
		const local = bridge({
			chatFolderStatus: vi.fn(async () => "not-picked" as const),
			allowChatFolder: vi.fn(async () => ({
				ok: true as const,
				folder: FOLDER,
			})),
		});
		await ensureChatFolder(local, FOLDER, SESSION);
		expect(local.allowChatFolder).toHaveBeenCalledWith(SESSION);
	});

	it("otherwise stops with the plain line and the choose-folder action, never a raw error", async () => {
		const local = bridge({
			chatFolderStatus: vi.fn(async () => "not-picked" as const),
		});
		const error = await ensureChatFolder(local, FOLDER, SESSION).catch(
			(failure: unknown) => failure,
		);
		expect(desktopErrorView(error)).toEqual({
			message: FOLDER_NOT_SET_UP,
			action: "choose-folder",
		});
	});

	it("says a folder that is gone is gone", async () => {
		const local = bridge({
			chatFolderStatus: vi.fn(async () => "gone" as const),
		});
		const error = await ensureChatFolder(local, FOLDER, SESSION).catch(
			(failure: unknown) => failure,
		);
		expect(desktopErrorView(error)).toEqual({
			message: FOLDER_GONE,
			action: "choose-folder",
		});
	});

	it("an older app without the status call is left to the push, whose refusal is mapped", async () => {
		await expect(
			ensureChatFolder({ allowChatFolder: undefined }, FOLDER, SESSION),
		).resolves.toBeUndefined();
	});
});

describe("choosing the folder again", () => {
	it("asks the app to choose and verify, passing the chat's repository only to compare", async () => {
		const local = bridge({
			chooseChatFolder: vi.fn(async () => ({
				status: "allowed" as const,
				folder: "/x",
				verified: "repository" as const,
			})),
		});
		expect(
			await chooseChatFolderAgain(local, { folder: FOLDER, repository: "a/b" }),
		).toEqual({ done: true });
		expect(local.chooseChatFolder).toHaveBeenCalledWith({
			folder: FOLDER,
			repository: "a/b",
		});
	});

	it("shows the app's reason when it refuses a different project, and nothing when the person closes the dialog", async () => {
		const refused = bridge({
			chooseChatFolder: vi.fn(async () => ({
				status: "refused" as const,
				reason: "different-repository",
				message: "That folder is acme/other, not acme/app.",
			})),
		});
		expect(
			await chooseChatFolderAgain(refused, {
				folder: FOLDER,
				repository: null,
			}),
		).toEqual({
			done: false,
			message: "That folder is acme/other, not acme/app.",
		});
		expect(
			await chooseChatFolderAgain(bridge(), {
				folder: FOLDER,
				repository: null,
			}),
		).toEqual({ done: false, message: null });
	});

	it("tells an older app's person to update, in plain words", async () => {
		expect(
			await chooseChatFolderAgain(
				{ chooseChatFolder: undefined },
				{ folder: FOLDER, repository: null },
			),
		).toEqual({
			done: false,
			message: "Update the ytimesy app to choose a folder here.",
		});
	});

	it("turns a thrown bridge error into a plain line", async () => {
		const local = bridge({
			chooseChatFolder: vi.fn(async () => {
				throw new Error(
					"Error invoking remote method 'ytimesy:local-choose-chat-folder': Error: Invalid folder.",
				);
			}),
		});
		const result = await chooseChatFolderAgain(local, {
			folder: FOLDER,
			repository: null,
		});
		expect(result).toEqual({
			done: false,
			message: "That did not work. Reload the page and try again.",
		});
	});
});
