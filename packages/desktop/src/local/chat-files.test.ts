import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	listChatFiles,
	readChatChanges,
	readChatFile,
	readChatImage,
	writeChatFile,
} from "./chat-files.ts";

const SESSION = "abcdef12-0000-4000-8000-000000000000";
let base: string;
let repo: string;
let worktree: string;
const allows = (folder: string) => folder === repo;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, stdio: "pipe" });

beforeEach(() => {
	base = fs.realpathSync.native(
		fs.mkdtempSync(path.join(os.tmpdir(), "yt-files-")),
	);
	repo = path.join(base, "app");
	fs.mkdirSync(repo);
	git(repo, "init", "--quiet", "-b", "main");
	git(repo, "config", "user.email", "t@example.com");
	git(repo, "config", "user.name", "t");
	git(repo, "config", "core.autocrlf", "false");
	fs.writeFileSync(path.join(repo, "README.md"), "# hi\n");
	git(repo, "add", ".");
	git(repo, "commit", "--quiet", "-m", "init");
	worktree = path.join(base, ".ytimesy-worktrees", "app-abcdef12");
	git(
		repo,
		"worktree",
		"add",
		"--quiet",
		"-b",
		"ytimesy/local-abcdef12",
		worktree,
	);
	fs.mkdirSync(path.join(worktree, "src"));
	fs.writeFileSync(path.join(worktree, "src", "b.ts"), "export const b = 1;\n");
	fs.writeFileSync(path.join(worktree, "a.txt"), "a\n");
	fs.mkdirSync(path.join(worktree, "node_modules", "x"), { recursive: true });
	fs.writeFileSync(path.join(worktree, "node_modules", "x", "i.js"), "x");
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

it("lists files only, sorted, without .git and node_modules", async () => {
	expect(await listChatFiles(repo, SESSION, allows)).toEqual({
		paths: ["README.md", "a.txt", "src/b.ts"],
		truncated: false,
	});
});

it("an empty worktree lists nothing, and a chat without one is refused", async () => {
	for (const file of ["README.md", "a.txt", "src"])
		fs.rmSync(path.join(worktree, file), { recursive: true });
	expect((await listChatFiles(repo, SESSION, allows)).paths).toEqual([]);
	fs.rmSync(worktree, { recursive: true, force: true });
	// No worktree yet is an ordinary state, not an error: nothing to list.
	expect(await listChatFiles(repo, SESSION, allows)).toEqual({
		paths: [],
		truncated: false,
	});
	expect(await readChatChanges(repo, SESSION, allows)).toEqual([]);
	await expect(readChatFile(repo, SESSION, "a.txt", allows)).rejects.toThrow(
		"no folder",
	);
});

it("a folder that is not a git repository (git is set up on the first send) lists nothing and has no changes", async () => {
	const plain = path.join(base, "plain");
	fs.mkdirSync(plain);
	fs.writeFileSync(path.join(plain, "note.txt"), "hi\n");
	const allowsPlain = (folder: string) => folder === plain;
	expect(await listChatFiles(plain, SESSION, allowsPlain)).toEqual({
		paths: [],
		truncated: false,
	});
	expect(await readChatChanges(plain, SESSION, allowsPlain)).toEqual([]);
	await expect(
		readChatFile(plain, SESSION, "note.txt", allowsPlain),
	).rejects.toThrow("no folder");
});

it("caps the listing and says so", async () => {
	const listing = await listChatFiles(repo, SESSION, allows, undefined, 2);
	expect(listing.paths).toHaveLength(2);
	expect(listing.truncated).toBe(true);
});

it("reads a text file", async () => {
	expect(await readChatFile(repo, SESSION, "src/b.ts", allows)).toEqual({
		text: "export const b = 1;\n",
		truncated: false,
		version: sha("export const b = 1;\n"),
	});
});

it("marks binary and too-large files", async () => {
	fs.writeFileSync(path.join(worktree, "bin.dat"), Buffer.from([1, 0, 2]));
	expect(await readChatFile(repo, SESSION, "bin.dat", allows)).toEqual({
		binary: true,
	});
	fs.writeFileSync(path.join(worktree, "big.txt"), "x".repeat(2000));
	expect(
		await readChatFile(repo, SESSION, "big.txt", allows, undefined, 1000),
	).toEqual({ tooLarge: true });
});

it("refuses a folder not picked, bad session ids and non-string input", async () => {
	await expect(listChatFiles(repo, SESSION, () => false)).rejects.toThrow(
		"did not pick",
	);
	await expect(listChatFiles(repo, "../x", allows)).rejects.toThrow(
		"Invalid chat",
	);
	await expect(readChatFile(repo, "nope", "a.txt", allows)).rejects.toThrow(
		"Invalid chat",
	);
	await expect(readChatFile(repo, SESSION, 5, allows)).rejects.toThrow(
		"Invalid path",
	);
	await expect(readChatFile(repo, SESSION, "", allows)).rejects.toThrow(
		"Invalid path",
	);
});

it("refuses absolute paths, .. segments and NUL", async () => {
	fs.writeFileSync(path.join(base, "secret.txt"), "s");
	for (const bad of [
		path.join(worktree, "a.txt"),
		"/etc/passwd",
		"../secret.txt",
		"src/../../secret.txt",
		"src/..",
		"a\0.txt",
		"C:\\x",
	])
		await expect(readChatFile(repo, SESSION, bad, allows)).rejects.toThrow(
			"Invalid path",
		);
});

it("refuses a symlink that escapes the worktree, and a missing file", async () => {
	fs.writeFileSync(path.join(base, "secret.txt"), "s");
	fs.symlinkSync(
		path.join(base, "secret.txt"),
		path.join(worktree, "link.txt"),
	);
	fs.symlinkSync(base, path.join(worktree, "linkdir"));
	await expect(readChatFile(repo, SESSION, "link.txt", allows)).rejects.toThrow(
		"Invalid path",
	);
	await expect(
		readChatFile(repo, SESSION, "linkdir/secret.txt", allows),
	).rejects.toThrow("Invalid path");
	await expect(readChatFile(repo, SESSION, "nope.txt", allows)).rejects.toThrow(
		"Could not read",
	);
	// An escaping link is not listed either.
	expect((await listChatFiles(repo, SESSION, allows)).paths).not.toContain(
		"link.txt",
	);
});

it("follows a symlink that stays inside the worktree", async () => {
	fs.symlinkSync("a.txt", path.join(worktree, "alias.txt"));
	expect(await readChatFile(repo, SESSION, "alias.txt", allows)).toEqual({
		text: "a\n",
		truncated: false,
		version: sha("a\n"),
	});
});

describe("writeChatFile", () => {
	const write = (
		relative: unknown,
		text: unknown,
		base: unknown = { version: sha("a\n") },
		maxBytes?: number,
	) =>
		writeChatFile(
			repo,
			SESSION,
			relative,
			text,
			base,
			allows,
			undefined,
			maxBytes,
		);
	const onDisk = (name: string) =>
		fs.readFileSync(path.join(worktree, name), "utf8");

	it("saves text and answers with the new version", async () => {
		expect(await write("a.txt", "changed\n")).toEqual({
			saved: true,
			version: sha("changed\n"),
		});
		expect(onDisk("a.txt")).toBe("changed\n");
		// The next read sees the same version the write answered with.
		const read = await readChatFile(repo, SESSION, "a.txt", allows);
		expect("version" in read && read.version).toBe(sha("changed\n"));
	});

	it("leaves no temp file, and keeps the file mode", async () => {
		fs.chmodSync(path.join(worktree, "a.txt"), 0o755);
		await write("a.txt", "x\n");
		// Windows has no POSIX permission bits.
		if (process.platform !== "win32")
			expect(fs.statSync(path.join(worktree, "a.txt")).mode & 0o777).toBe(
				0o755,
			);
		expect(
			fs.readdirSync(worktree).filter((name) => name.includes(".tmp")),
		).toEqual([]);
	});

	it("keeps CRLF line endings the file had", async () => {
		fs.writeFileSync(path.join(worktree, "w.txt"), "one\r\ntwo\r\n");
		await write("w.txt", "one\nTWO\nthree\n", {
			version: sha("one\r\ntwo\r\n"),
		});
		expect(onDisk("w.txt")).toBe("one\r\nTWO\r\nthree\r\n");
		// An LF file stays LF.
		await write("a.txt", "x\ny\n");
		expect(onDisk("a.txt")).toBe("x\ny\n");
	});

	it("does not change the file when the page's version is old, and says what is there", async () => {
		fs.writeFileSync(path.join(worktree, "a.txt"), "agent wrote this\n");
		expect(await write("a.txt", "mine\n")).toEqual({
			conflict: true,
			version: sha("agent wrote this\n"),
		});
		expect(onDisk("a.txt")).toBe("agent wrote this\n");
	});

	it("overwrites a changed file only when told to", async () => {
		fs.writeFileSync(path.join(worktree, "a.txt"), "agent wrote this\n");
		expect(await write("a.txt", "mine\n", { overwrite: true })).toEqual({
			saved: true,
			version: sha("mine\n"),
		});
		expect(onDisk("a.txt")).toBe("mine\n");
	});

	it("refuses a save with no usable base", async () => {
		for (const bad of [null, {}, { version: 5 }, "x", { overwrite: 1 }])
			await expect(write("a.txt", "x\n", bad)).rejects.toThrow("Invalid save");
		await expect(
			writeChatFile(repo, SESSION, "a.txt", "x\n", undefined, allows),
		).rejects.toThrow("Invalid save");
		expect(onDisk("a.txt")).toBe("a\n");
	});

	it("refuses binary text and files, and text over the cap", async () => {
		await expect(write("a.txt", "a\0b")).rejects.toThrow("isn't text");
		fs.writeFileSync(path.join(worktree, "bin.dat"), Buffer.from([1, 0, 2]));
		await expect(write("bin.dat", "x", { overwrite: true })).rejects.toThrow(
			"isn't text",
		);
		await expect(
			write("a.txt", "x".repeat(2000), undefined, 1000),
		).rejects.toThrow("too large");
		await expect(write("a.txt", 5)).rejects.toThrow("Invalid save");
		expect(onDisk("a.txt")).toBe("a\n");
	});

	it("refuses an existing file that is over the cap, so a truncated view never overwrites it", async () => {
		fs.writeFileSync(path.join(worktree, "big.txt"), "x".repeat(2000));
		await expect(
			write("big.txt", "x", { overwrite: true }, 1000),
		).rejects.toThrow("too large");
		expect(onDisk("big.txt")).toBe("x".repeat(2000));
	});

	it("refuses traversal, absolute paths and a folder not picked", async () => {
		fs.writeFileSync(path.join(base, "secret.txt"), "s");
		for (const bad of [
			"../secret.txt",
			"src/../../secret.txt",
			path.join(worktree, "a.txt"),
			"/etc/hosts",
			"a\0.txt",
			"",
			5,
		])
			await expect(write(bad, "x")).rejects.toThrow("Invalid path");
		expect(fs.readFileSync(path.join(base, "secret.txt"), "utf8")).toBe("s");
		await expect(
			writeChatFile(
				repo,
				SESSION,
				"a.txt",
				"x",
				{ overwrite: true },
				() => false,
			),
		).rejects.toThrow("did not pick");
		await expect(
			writeChatFile(repo, "nope", "a.txt", "x", { overwrite: true }, allows),
		).rejects.toThrow("Invalid chat");
	});

	it("never writes through a symlink, to a file or into a linked folder", async () => {
		fs.writeFileSync(path.join(base, "secret.txt"), "s");
		fs.symlinkSync(
			path.join(base, "secret.txt"),
			path.join(worktree, "link.txt"),
		);
		fs.symlinkSync(base, path.join(worktree, "linkdir"));
		fs.symlinkSync(
			path.join(worktree, "a.txt"),
			path.join(worktree, "inner.txt"),
		);
		for (const bad of ["link.txt", "linkdir/secret.txt", "inner.txt"])
			await expect(write(bad, "x", { overwrite: true })).rejects.toThrow(
				/Invalid path|link/,
			);
		expect(fs.readFileSync(path.join(base, "secret.txt"), "utf8")).toBe("s");
		expect(onDisk("a.txt")).toBe("a\n");
		expect(
			fs.lstatSync(path.join(worktree, "inner.txt")).isSymbolicLink(),
		).toBe(true);
	});

	it("never writes into .git, however it is spelled or reached", async () => {
		const gitFile = path.join(worktree, ".git");
		const before = fs.readFileSync(gitFile, "utf8");
		fs.symlinkSync(
			path.join(repo, ".git", "worktrees"),
			path.join(worktree, "g"),
		);
		for (const bad of [".git", ".GIT", ".git/config", "g/x", "src/.git/x"])
			await expect(write(bad, "x", { overwrite: true })).rejects.toThrow();
		expect(fs.readFileSync(gitFile, "utf8")).toBe(before);
	});

	it("does not create files: a missing one is refused", async () => {
		await expect(write("new.txt", "x", { overwrite: true })).rejects.toThrow(
			"Could not",
		);
		expect(fs.existsSync(path.join(worktree, "new.txt"))).toBe(false);
	});

	// Windows creates files in a read-only folder.
	it.skipIf(process.platform === "win32")(
		"is atomic: a failed write leaves the old file whole and no temp behind",
		async () => {
			// A read-only folder makes the temp file impossible to create.
			fs.mkdirSync(path.join(worktree, "ro"));
			fs.writeFileSync(path.join(worktree, "ro", "f.txt"), "old\n");
			fs.chmodSync(path.join(worktree, "ro"), 0o555);
			try {
				await expect(
					write("ro/f.txt", "new\n", { overwrite: true }),
				).rejects.toThrow("Could not save");
			} finally {
				fs.chmodSync(path.join(worktree, "ro"), 0o755);
			}
			expect(onDisk("ro/f.txt")).toBe("old\n");
			expect(fs.readdirSync(path.join(worktree, "ro"))).toEqual(["f.txt"]);
		},
	);

	it("shows as a plain working-tree change in git, nothing committed", async () => {
		const head = git(worktree, "rev-parse", "HEAD").toString();
		await write("README.md", "# new\n", {
			version: sha("# hi\n"),
		});
		expect(git(worktree, "status", "--porcelain").toString().trim()).toMatch(
			/M README.md/,
		);
		expect(git(worktree, "rev-parse", "HEAD").toString()).toBe(head);
	});
});

describe("readChatChanges", () => {
	it("is empty for a clean worktree", async () => {
		expect(await readChatChanges(repo, SESSION, allows)).toEqual([]);
	});

	it("lists a saved edit as a working-tree change with its patch", async () => {
		await writeChatFile(
			repo,
			SESSION,
			"README.md",
			"# hi\nmore\n",
			{ overwrite: true },
			allows,
		);
		const changes = await readChatChanges(repo, SESSION, allows);
		expect(changes).toHaveLength(1);
		expect(changes[0]).toMatchObject({
			path: "README.md",
			change: "update",
			additions: 1,
			deletions: 0,
		});
		expect(changes[0]?.preview).toContain("+more");
	});

	it("shows a deletion, and nothing once it is committed", async () => {
		fs.rmSync(path.join(worktree, "README.md"));
		const changes = await readChatChanges(repo, SESSION, allows);
		expect(changes.map((c) => [c.path, c.change])).toEqual([
			["README.md", "delete"],
		]);
		git(worktree, "add", "-A");
		git(
			worktree,
			"-c",
			"user.email=t@e.com",
			"-c",
			"user.name=t",
			"commit",
			"-qm",
			"x",
		);
		expect(await readChatChanges(repo, SESSION, allows)).toEqual([]);
	});

	it("refuses a folder not picked and a bad chat id", async () => {
		await expect(readChatChanges(repo, SESSION, () => false)).rejects.toThrow(
			"did not pick",
		);
		await expect(readChatChanges(repo, "../x", allows)).rejects.toThrow(
			"Invalid chat",
		);
	});
});

describe("an image the chat names", () => {
	const PNG = Buffer.from(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
		"base64",
	);
	const shown = { dataUrl: `data:image/png;base64,${PNG.toString("base64")}` };
	let temporary: string;
	let elsewhere: string;
	const read = (named: unknown, maxBytes?: number) =>
		readChatImage(repo, SESSION, named, allows, undefined, maxBytes, [
			temporary,
		]);
	beforeEach(() => {
		temporary = path.join(base, "temporary");
		elsewhere = path.join(base, "elsewhere");
		for (const folder of [temporary, elsewhere]) {
			fs.mkdirSync(folder);
			fs.writeFileSync(path.join(folder, "shot.png"), PNG);
		}
		fs.writeFileSync(path.join(worktree, "src", "logo.png"), PNG);
	});

	it("opens from the worktree, by either path, and from a temporary folder", async () => {
		for (const named of [
			"src/logo.png",
			path.join(worktree, "src", "logo.png"),
			path.join(temporary, "shot.png"),
		])
			expect(await read(named)).toEqual(shown);
	});

	it("opens nowhere else: another folder, a way out, a link out", async () => {
		fs.symlinkSync(
			path.join(elsewhere, "shot.png"),
			path.join(temporary, "link.png"),
		);
		fs.symlinkSync(
			path.join(elsewhere, "shot.png"),
			path.join(worktree, "link.png"),
		);
		for (const named of [
			path.join(elsewhere, "shot.png"),
			`${temporary}/../elsewhere/shot.png`,
			"../../elsewhere/shot.png",
			path.join(temporary, "link.png"),
			"link.png",
			path.join(temporary, "gone.png"),
			"",
			null,
		])
			await expect(read(named)).rejects.toThrow(
				/Could not open that image|Invalid path/,
			);
		await expect(
			readChatImage(elsewhere, SESSION, "src/logo.png", allows),
		).rejects.toThrow();
	});

	it("shows only what is an image by its bytes, and not a huge one", async () => {
		fs.writeFileSync(path.join(temporary, "keys.png"), "SECRET=1");
		await expect(read(path.join(temporary, "keys.png"))).rejects.toThrow(
			"isn't an image",
		);
		expect(await read("src/logo.png", 10)).toEqual({ tooLarge: true });
	});
});
