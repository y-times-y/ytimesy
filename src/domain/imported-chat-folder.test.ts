import { describe, expect, it, vi } from "vitest";
import {
	type AllowChatFolderResult,
	chooseAnotherFolder,
	prepareImportedSend,
	usingFolderLine,
} from "./imported-chat-folder";

const allowOk = (folder: string): AllowChatFolderResult => ({
	ok: true,
	folder,
});

describe("prepareImportedSend", () => {
	it("sends at once when the computer already allows the folder, saying nothing", async () => {
		const allow = vi.fn();
		const step = await prepareImportedSend({
			chatId: "c1",
			folder: "/w/api",
			allowed: ["/w/api"],
			allow,
		});
		expect(step).toEqual({ kind: "ready", folder: "/w/api", note: null });
		expect(allow).not.toHaveBeenCalled();
	});

	it("allows the folder by the first message, then sends, with one quiet line", async () => {
		const allow = vi.fn(async () => allowOk("/w/api"));
		const step = await prepareImportedSend({
			chatId: "c1",
			folder: "/w/api",
			allowed: [],
			allow,
		});
		expect(allow).toHaveBeenCalledWith("c1");
		expect(step).toEqual({
			kind: "ready",
			folder: "/w/api",
			note: "Using api",
		});
	});

	it("offers the choice, and sends nothing, when the folder is gone", async () => {
		const step = await prepareImportedSend({
			chatId: "c1",
			folder: "/w/gone",
			allowed: [],
			allow: async () => ({
				ok: false,
				reason: "missing",
				message: "This folder is gone.",
			}),
		});
		expect(step).toEqual({
			kind: "choose",
			reason: "missing",
			message: "This folder is gone.",
		});
	});

	it("offers the choice for a folder that is too broad", async () => {
		const step = await prepareImportedSend({
			chatId: "c1",
			folder: "/Users/ada",
			allowed: [],
			allow: async () => ({
				ok: false,
				reason: "home",
				message: "Your home folder is too broad to work in.",
			}),
		});
		expect(step).toMatchObject({ kind: "choose", reason: "home" });
	});

	it("offers the choice when the app cannot allow folders (an older app)", async () => {
		const step = await prepareImportedSend({
			chatId: "c1",
			folder: "/w/api",
			allowed: [],
			allow: undefined,
		});
		expect(step.kind).toBe("choose");
	});

	it("offers the choice when the allow call fails", async () => {
		const step = await prepareImportedSend({
			chatId: "c1",
			folder: "/w/api",
			allowed: [],
			allow: async () => {
				throw new Error("ipc");
			},
		});
		expect(step.kind).toBe("choose");
	});

	it("has no folder to allow for a chat that is not an imported one", async () => {
		const step = await prepareImportedSend({
			chatId: "c1",
			folder: null,
			allowed: [],
			allow: vi.fn(),
		});
		expect(step).toEqual({ kind: "ready", folder: null, note: null });
	});
});

describe("chooseAnotherFolder", () => {
	it("takes the folder the person picks, and names it", async () => {
		const step = await chooseAnotherFolder(async () => ({
			folder: "/w/other",
		}));
		expect(step).toEqual({
			kind: "ready",
			folder: "/w/other",
			note: "Using other",
		});
	});
	it("does nothing when the dialog is cancelled", async () => {
		expect(
			await chooseAnotherFolder(async () => ({ folder: null })),
		).toBeNull();
	});
	it("says so when the picked folder cannot be opened", async () => {
		const step = await chooseAnotherFolder(async () => ({
			folder: "/Users/ada/Documents/x",
			access: { message: "ytimesy needs access to this folder." },
		}));
		expect(step).toMatchObject({ kind: "choose", reason: "unreadable" });
	});
});

describe("usingFolderLine", () => {
	it("names the folder by its last part", () => {
		expect(usingFolderLine("/Users/ada/code/api/")).toBe("Using api");
		expect(usingFolderLine("C:\\code\\web")).toBe("Using web");
	});
});
