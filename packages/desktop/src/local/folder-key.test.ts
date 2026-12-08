import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	folderIsPicked,
	folderKey,
	folderSpellings,
	sameFolder,
} from "./folder-key.ts";

it("treats Windows spellings of one folder as one folder", () => {
	expect(sameFolder("C:\\Code\\App", "c:\\code\\app\\", "win32")).toBe(true);
	expect(sameFolder("C:\\Code\\App", "C:/Code/App", "win32")).toBe(true);
	expect(sameFolder("C:\\Code\\App", "D:\\Code\\App", "win32")).toBe(false);
	expect(sameFolder("C:\\Code\\App", "C:\\Code\\App2", "win32")).toBe(false);
});

it("keeps a drive root a root", () => {
	expect(folderKey("C:\\", "win32")).toBe("c:\\");
});

it("compares POSIX paths as they are (case matters there)", () => {
	expect(sameFolder("/home/a/Code", "/home/a/code", "linux")).toBe(false);
	expect(sameFolder("/home/a/Code/", "/home/a/Code", "linux")).toBe(true);
});

describe("the same folder spelled another way", () => {
	let base: string;
	beforeEach(() => {
		base = fs.realpathSync.native(
			fs.mkdtempSync(path.join(os.tmpdir(), "folder-key-")),
		);
		fs.mkdirSync(path.join(base, "Code", "app"), { recursive: true });
	});
	afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

	it("follows a symlink to the folder it points at", () => {
		const link = path.join(base, "link");
		fs.symlinkSync(path.join(base, "Code"), link);
		expect(
			sameFolder(path.join(link, "app"), path.join(base, "Code", "app")),
		).toBe(true);
		expect(sameFolder(link, path.join(base, "Code", "app"))).toBe(false);
	});

	it("does not call a link to another folder the same folder", () => {
		const other = path.join(base, "Code", "other");
		fs.mkdirSync(other);
		const link = path.join(base, "to-other");
		fs.symlinkSync(other, link);
		expect(sameFolder(link, path.join(base, "Code", "app"))).toBe(false);
	});

	it("ignores trailing separators and dot segments", () => {
		const app = path.join(base, "Code", "app");
		expect(sameFolder(`${app}${path.sep}`, app)).toBe(true);
		expect(
			sameFolder(path.join(base, "Code", ".", "app", "..", "app"), app),
		).toBe(true);
	});

	it.skipIf(process.platform !== "darwin")(
		"treats /var and /private/var as one place on macOS",
		() => {
			expect(sameFolder("/var/tmp", "/private/var/tmp")).toBe(true);
			expect(folderKey("/var/folders/zz/gone-folder")).toBe(
				"/private/var/folders/zz/gone-folder",
			);
		},
	);

	it.skipIf(process.platform !== "darwin")(
		"uses the disk's own letter case on a volume that ignores case",
		() => {
			const lower = path.join(base, "code", "APP");
			// Only meaningful when this volume ignores case.
			if (!fs.existsSync(lower)) return;
			expect(sameFolder(lower, path.join(base, "Code", "app"))).toBe(true);
		},
	);

	it("compares by the disk's answer for a case-insensitive volume (injected)", () => {
		const disk = (folder: string) => folder.toLowerCase();
		expect(
			sameFolder("/Vol/Code/App", "/vol/code/app/", process.platform, disk),
		).toBe(true);
		expect(
			sameFolder("/Vol/Code/App", "/vol/code/app2", process.platform, disk),
		).toBe(false);
	});

	it("keeps comparing a folder that is gone, through its parent's links", () => {
		const link = path.join(base, "link");
		fs.symlinkSync(path.join(base, "Code"), link);
		expect(
			sameFolder(
				path.join(link, "moved-away"),
				path.join(base, "Code", "moved-away"),
			),
		).toBe(true);
		expect(
			sameFolder(
				path.join(link, "moved-away"),
				path.join(base, "Code", "other"),
			),
		).toBe(false);
	});

	it("lists the spellings a picker may have given, the stored one first", () => {
		const app = path.join(base, "Code", "app");
		expect(folderSpellings(app)[0]).toBe(app);
		if (process.platform === "darwin") {
			const viaLink = path.join("/var", "tmp");
			expect(folderSpellings(viaLink)).toEqual(
				expect.arrayContaining([viaLink, "/private/var/tmp"]),
			);
			expect(folderSpellings("/private/var/tmp")).toEqual(
				expect.arrayContaining(["/private/var/tmp", "/var/tmp"]),
			);
		}
		expect(folderSpellings("C:\\a", "win32")).toEqual(["C:\\a"]);
	});

	it("keeps the server's opaque folder id as it is, not as a path under the working folder", () => {
		expect(folderKey("folder:cf1bc40f9ed3de04aaa5dbc4")).toBe(
			"folder:cf1bc40f9ed3de04aaa5dbc4",
		);
	});

	it("expands a leading ~ to the home folder", () => {
		expect(
			sameFolder("~/Code/app", path.join(os.homedir(), "Code", "app")),
		).toBe(true);
		expect(sameFolder("~", os.homedir())).toBe(true);
	});
});

describe("folderIsPicked", () => {
	const real = (folder: string) =>
		folder.startsWith("/tmp") ? `/private${folder}` : folder;
	it.skipIf(process.platform === "win32")(
		"accepts a picked folder spelled through a link",
		() => {
			expect(
				folderIsPicked(
					["/tmp/work/app"],
					"/private/tmp/work/app",
					process.platform,
					real,
				),
			).toBe(true);
			expect(
				folderIsPicked(
					["/private/tmp/work/app"],
					"/tmp/work/app",
					process.platform,
					real,
				),
			).toBe(true);
		},
	);
	it.skipIf(process.platform === "win32")(
		"accepts a trailing separator",
		() => {
			expect(
				folderIsPicked(["/work/app"], "/work/app/", process.platform, real),
			).toBe(true);
		},
	);
	it("refuses a folder that was not picked", () => {
		expect(
			folderIsPicked(["/work/app"], "/work/other", process.platform, real),
		).toBe(false);
		expect(folderIsPicked([], "/work/app", process.platform, real)).toBe(false);
	});
});
