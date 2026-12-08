import { describe, expect, it } from "vitest";
import { type ChatFolderFs, checkChatFolder } from "./chat-folder.ts";

const HOME = "/Users/ada";

function fsWith(
	dirs: Record<string, string | null>,
	overrides: Partial<ChatFolderFs> = {},
): ChatFolderFs {
	return {
		realpath: (folder) => {
			if (!(folder in dirs))
				throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
			return dirs[folder] ?? folder;
		},
		isDirectory: (folder) =>
			folder in dirs || Object.values(dirs).includes(folder),
		canRead: () => true,
		...overrides,
	};
}

const check = (
	folder: string,
	dirs: Record<string, string | null>,
	overrides: Partial<ChatFolderFs> = {},
) =>
	checkChatFolder(folder, {
		fs: fsWith(dirs, overrides),
		home: HOME,
		platform: "darwin",
	});

describe("checkChatFolder", () => {
	it("accepts a folder that exists and can be read", () => {
		expect(
			check("/Users/ada/code/api", { "/Users/ada/code/api": null }),
		).toEqual({
			ok: true,
			folder: "/Users/ada/code/api",
		});
	});

	it("says missing for a folder that is gone", () => {
		const result = check("/Users/ada/code/gone", {});
		expect(result).toMatchObject({ ok: false, reason: "missing" });
	});

	it("says missing for a path that is a file", () => {
		const result = check(
			"/Users/ada/notes.txt",
			{},
			{
				realpath: (folder) => folder,
				isDirectory: () => false,
			},
		);
		expect(result).toMatchObject({ ok: false, reason: "missing" });
	});

	it("says unreadable for a folder it cannot open", () => {
		const result = check(
			"/Users/ada/locked",
			{ "/Users/ada/locked": null },
			{
				canRead: () => false,
			},
		);
		expect(result).toMatchObject({ ok: false, reason: "unreadable" });
	});

	it("refuses the home folder and anything above it", () => {
		for (const folder of ["/Users/ada", "/Users/ada/", "/Users"]) {
			expect(
				check(folder, { [folder]: null, "/Users/ada": null, "/Users": null }),
			).toMatchObject({ ok: false, reason: "home" });
		}
	});

	it("refuses a filesystem root", () => {
		expect(check("/", { "/": null })).toMatchObject({
			ok: false,
			reason: "root",
		});
		expect(
			checkChatFolder("C:\\", {
				fs: fsWith({ "C:\\": null }),
				home: "C:\\Users\\ada",
				platform: "win32",
			}),
		).toMatchObject({ ok: false, reason: "root" });
	});

	it("refuses system folders, and folders inside them", () => {
		for (const folder of ["/usr", "/usr/lib/node", "/System/Library", "/etc"]) {
			expect(check(folder, { [folder]: null })).toMatchObject({
				ok: false,
				reason: "system",
			});
		}
	});

	it("looks through a link: a folder that points at home is home", () => {
		const result = check("/Users/ada/code/link", {
			"/Users/ada/code/link": "/Users/ada",
		});
		expect(result).toMatchObject({ ok: false, reason: "home" });
	});

	it("looks through a link into a system folder", () => {
		const result = check("/Users/ada/code/bin", {
			"/Users/ada/code/bin": "/usr/bin",
		});
		expect(result).toMatchObject({ ok: false, reason: "system" });
	});

	it("keeps the folder as written when a link resolves elsewhere inside the user's files", () => {
		const result = check("/Users/ada/code/link", {
			"/Users/ada/code/link": "/Volumes/work/api",
		});
		expect(result).toEqual({
			ok: true,
			// As written (no drive letter is added on Windows).
			folder: "/Users/ada/code/link",
		});
	});

	it("gives a short reason for each refusal", () => {
		for (const [folder, dirs] of [
			["/", { "/": null }],
			["/Users/ada", { "/Users/ada": null }],
			["/usr", { "/usr": null }],
			["/gone", {}],
		] as const) {
			const result = check(folder, dirs);
			expect(result.ok).toBe(false);
			if (!result.ok) {
				expect(result.message.length).toBeGreaterThan(5);
				expect(result.message.length).toBeLessThan(90);
				expect(result.message).not.toMatch(/imported/i);
			}
		}
	});
});
