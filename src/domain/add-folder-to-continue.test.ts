import { describe, expect, it, vi } from "vitest";
import { addFolderToContinue } from "./add-folder-to-continue";

const FOLDER = "/Users/a/code/app";

describe("addFolderToContinue", () => {
	it("continues when the person picked the chat's own folder", async () => {
		const add = vi.fn(async () => ({ folder: FOLDER }));
		expect(await addFolderToContinue(FOLDER, add)).toEqual({ kind: "added" });
		expect(add).toHaveBeenCalledOnce();
	});

	it("asks for the chat's folder when another one was picked", async () => {
		const result = await addFolderToContinue(FOLDER, async () => ({
			folder: "/Users/a/other",
		}));
		expect(result).toEqual({
			kind: "wrong-folder",
			message: "Pick this session's folder: app",
		});
	});

	it("does nothing when the dialog was closed or failed", async () => {
		expect(
			await addFolderToContinue(FOLDER, async () => ({ folder: null })),
		).toEqual({ kind: "cancelled" });
		expect(
			await addFolderToContinue(FOLDER, async () => {
				throw new Error("no");
			}),
		).toEqual({ kind: "cancelled" });
	});

	it("says what the app could not open", async () => {
		expect(
			await addFolderToContinue(FOLDER, async () => ({
				folder: FOLDER,
				access: { message: "Allow access to app" },
			})),
		).toEqual({ kind: "no-access", message: "Allow access to app" });
	});
});
