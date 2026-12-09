import { describe, expect, it } from "vitest";
import {
	type EnsureFolderFs,
	ensureChatFolder,
	planChatFolder,
} from "./ensure-chat-folder.ts";

const HOME = "/Users/pat";

/** An in-memory disk: folders, files, and links by path. */
function disk(input: {
	dirs?: string[];
	files?: string[];
	links?: Record<string, string>;
	uid?: number;
	failMkdir?: boolean;
}) {
	const dirs = new Set(input.dirs ?? ["/", "/Users", HOME]);
	const files = new Set(input.files ?? []);
	const links = input.links ?? {};
	const made: string[] = [];
	const resolve = (target: string): string => {
		for (const [from, to] of Object.entries(links))
			if (target === from || target.startsWith(`${from}/`))
				return resolve(to + target.slice(from.length));
		return target;
	};
	const fsApi: EnsureFolderFs = {
		stat: (target) => {
			const real = resolve(target);
			if (dirs.has(real)) return { isDirectory: true, uid: input.uid ?? 501 };
			if (files.has(real)) return { isDirectory: false, uid: input.uid ?? 501 };
			return null;
		},
		realpath: (target) => {
			const real = resolve(target);
			if (!dirs.has(real) && !files.has(real)) throw new Error("ENOENT");
			return real;
		},
		mkdirp: (target) => {
			if (input.failMkdir) throw new Error("EACCES");
			let at = target;
			while (at !== "/" && !dirs.has(at)) {
				dirs.add(at);
				made.push(at);
				at = at.slice(0, at.lastIndexOf("/")) || "/";
			}
		},
	};
	return { fs: fsApi, made, dirs };
}

const run = (folder: string, d: ReturnType<typeof disk>) =>
	ensureChatFolder(folder, {
		fs: d.fs,
		home: HOME,
		platform: "darwin",
		uid: 501,
	});

describe("ensureChatFolder", () => {
	it("changes nothing when the folder exists", () => {
		const d = disk({ dirs: ["/", "/Users", HOME, `${HOME}/app`] });
		expect(run(`${HOME}/app`, d)).toEqual({
			ok: true,
			folder: `${HOME}/app`,
			created: false,
			fallback: false,
		});
		expect(d.made).toEqual([]);
	});

	it("creates a missing folder under home, with its parents", () => {
		const d = disk({});
		expect(run(`${HOME}/work/deep/app`, d)).toEqual({
			ok: true,
			folder: `${HOME}/work/deep/app`,
			created: true,
			fallback: false,
		});
		expect(d.dirs.has(`${HOME}/work/deep/app`)).toBe(true);
	});

	it("falls back to ~/ytimesy/<name> when the path is outside home and its parent is missing", () => {
		const d = disk({});
		expect(run("/opt/gone/parent/app", d)).toEqual({
			ok: true,
			folder: `${HOME}/ytimesy/app`,
			created: true,
			fallback: true,
		});
		expect(d.dirs.has("/opt/gone")).toBe(false);
	});

	it("creates one folder directly in an existing folder outside home that the user owns", () => {
		const d = disk({
			dirs: ["/", "/Users", HOME, "/Volumes", "/Volumes/Work"],
		});
		expect(run("/Volumes/Work/app", d)).toMatchObject({
			ok: true,
			folder: "/Volumes/Work/app",
			created: true,
			fallback: false,
		});
	});

	it("falls back when the parent outside home belongs to someone else", () => {
		const d = disk({
			dirs: ["/", "/Users", HOME, "/Volumes", "/Volumes/Work"],
			uid: 0,
		});
		expect(run("/Volumes/Work/app", d)).toMatchObject({
			ok: true,
			folder: `${HOME}/ytimesy/app`,
			fallback: true,
		});
	});

	it("falls back when a link under home leads out of it", () => {
		const d = disk({
			dirs: ["/", "/Users", HOME, "/srv", "/srv/data"],
			links: { [`${HOME}/out`]: "/srv/data" },
		});
		expect(run(`${HOME}/out/app`, d)).toMatchObject({
			ok: true,
			folder: `${HOME}/ytimesy/app`,
			fallback: true,
		});
		expect(d.dirs.has("/srv/data/app")).toBe(false);
	});

	it("refuses the root, system folders and relative paths", () => {
		const d = disk({});
		for (const folder of [
			"/",
			"/usr/local/app",
			"/etc/x",
			"/System/x",
			"/Applications/x",
			"work/app",
			"",
		]) {
			expect(run(folder, d).ok).toBe(false);
		}
		expect(d.made).toEqual([]);
	});

	it("allows the user's own Library folder", () => {
		const d = disk({});
		expect(run(`${HOME}/Library/app`, d)).toMatchObject({
			ok: true,
			created: true,
		});
	});

	it("says a short plain error when making the folder fails", () => {
		const d = disk({ failMkdir: true });
		expect(run(`${HOME}/app`, d)).toEqual({
			ok: false,
			message: "Could not create app.",
		});
	});

	it("refuses a path that is a file", () => {
		const d = disk({ files: [`${HOME}/app`] });
		expect(run(`${HOME}/app`, d)).toEqual({
			ok: false,
			message: "app is a file, not a folder.",
		});
	});

	it("plans without making anything", () => {
		const d = disk({});
		expect(
			planChatFolder(`${HOME}/app`, {
				fs: d.fs,
				home: HOME,
				platform: "darwin",
				uid: 501,
			}),
		).toEqual({ kind: "create", folder: `${HOME}/app`, fallback: false });
		expect(d.made).toEqual([]);
	});
});
