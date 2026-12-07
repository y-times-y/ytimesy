import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { localMemoryFiles } from "./local-memory-files";

let root: string;
beforeEach(() => {
	root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "lmf-")), "memory");
});
afterEach(() => {
	fs.rmSync(path.dirname(root), { recursive: true, force: true });
});

const git = (...args: string[]) =>
	execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

describe("local memory files", () => {
	it("starts empty and reads back what it wrote, as plain Markdown under the root", async () => {
		const store = localMemoryFiles({ root });
		const empty = await store.snapshot();
		expect(empty.files).toEqual({});
		const outcome = await store.commit(
			empty,
			[
				{ path: "personal/style.md", content: "# style\n- Prefers tabs\n" },
				{
					path: "MEMORY.md",
					content: "# Memory\n\n## Index\n- [[personal/style]]\n",
				},
			],
			"Remember Prefers tabs",
		);
		expect(outcome).toMatchObject({ ok: true });
		expect(fs.readFileSync(path.join(root, "personal/style.md"), "utf8")).toBe(
			"# style\n- Prefers tabs\n",
		);
		const again = await store.snapshot();
		expect(Object.keys(again.files).sort()).toEqual([
			"MEMORY.md",
			"personal/style.md",
		]);
	});

	it("keeps a local git repo: one commit per write, named files only, message as given, never force", async () => {
		const store = localMemoryFiles({ root });
		let snap = await store.snapshot();
		await store.commit(
			snap,
			[{ path: "personal/a.md", content: "# a\n- one\n" }],
			"Remember one",
		);
		// A stray file the app did not write is never staged.
		fs.writeFileSync(path.join(root, "personal/stray.md"), "# stray\n");
		snap = await store.snapshot();
		await store.commit(
			snap,
			[{ path: "personal/a.md", content: "# a\n- one\n- two\n" }],
			"Remember two",
		);
		const log = git("log", "--format=%s").split("\n");
		expect(log).toEqual(["Remember two", "Remember one"]);
		expect(git("show", "--name-only", "--format=", "HEAD")).toBe(
			"personal/a.md",
		);
		expect(git("status", "--porcelain")).toContain("?? personal/stray.md");
		// No identity of a person or an account GitHub could match.
		expect(git("log", "-1", "--format=%ae")).toMatch(/\.invalid$/);
	});

	it("records a deletion as a commit too", async () => {
		const store = localMemoryFiles({ root });
		let snap = await store.snapshot();
		await store.commit(
			snap,
			[{ path: "personal/a.md", content: "# a\n- one\n" }],
			"Remember one",
		);
		snap = await store.snapshot();
		await store.commit(
			snap,
			[{ path: "personal/a.md", content: null }],
			"Forget a",
		);
		expect(fs.existsSync(path.join(root, "personal/a.md"))).toBe(false);
		expect(git("log", "-1", "--format=%s")).toBe("Forget a");
	});

	it("reports a conflict, with the current state, when a file changed since the base", async () => {
		const store = localMemoryFiles({ root });
		let snap = await store.snapshot();
		await store.commit(
			snap,
			[{ path: "personal/a.md", content: "# a\n- one\n" }],
			"x",
		);
		snap = await store.snapshot();
		fs.writeFileSync(path.join(root, "personal/a.md"), "# a\n- one\n- other\n");
		const outcome = await store.commit(
			snap,
			[{ path: "personal/a.md", content: "# a\n- one\n- mine\n" }],
			"y",
		);
		expect(outcome.ok).toBe(false);
		expect(!outcome.ok && outcome.current.files["personal/a.md"]).toContain(
			"other",
		);
		expect(fs.readFileSync(path.join(root, "personal/a.md"), "utf8")).toContain(
			"other",
		);
	});

	it("writes nothing outside its folder: traversal, absolute, dot-git and non-Markdown paths are refused", async () => {
		const store = localMemoryFiles({ root });
		const snap = await store.snapshot();
		const outside = path.join(path.dirname(root), "escape.md");
		for (const bad of [
			"../escape.md",
			"personal/../../escape.md",
			outside,
			".git/config",
			".git/hooks/pre-commit.md",
			"personal/a.txt",
			"personal//a.md",
		])
			await expect(
				store.commit(snap, [{ path: bad, content: "x" }], "bad"),
			).rejects.toThrow();
		expect(fs.existsSync(outside)).toBe(false);
	});

	it("does not follow a symlink, to read or to write", async () => {
		const store = localMemoryFiles({ root });
		let snap = await store.snapshot();
		await store.commit(
			snap,
			[{ path: "personal/a.md", content: "# a\n" }],
			"x",
		);
		const secretDir = path.join(path.dirname(root), "elsewhere");
		fs.mkdirSync(secretDir);
		fs.writeFileSync(path.join(secretDir, "token.md"), "- private\n");
		fs.symlinkSync(secretDir, path.join(root, "projects"));
		fs.symlinkSync(
			path.join(secretDir, "token.md"),
			path.join(root, "personal/link.md"),
		);
		snap = await store.snapshot();
		expect(Object.keys(snap.files)).toEqual(["personal/a.md"]);
		await expect(
			store.commit(
				snap,
				[{ path: "projects/x/new.md", content: "- pwn\n" }],
				"w",
			),
		).rejects.toThrow();
		expect(fs.existsSync(path.join(secretDir, "x"))).toBe(false);
		await expect(
			store.commit(
				snap,
				[{ path: "personal/link.md", content: "- overwritten\n" }],
				"w",
			),
		).rejects.toThrow();
		expect(fs.readFileSync(path.join(secretDir, "token.md"), "utf8")).toBe(
			"- private\n",
		);
	});

	it("works without git, and writes are still files", async () => {
		const store = localMemoryFiles({ root, git: false });
		const snap = await store.snapshot();
		const outcome = await store.commit(
			snap,
			[{ path: "personal/a.md", content: "# a\n" }],
			"x",
		);
		expect(outcome).toMatchObject({ ok: true, hash: null });
		expect(fs.existsSync(path.join(root, ".git"))).toBe(false);
		expect(await store.history("personal/a.md", 5)).toEqual([]);
	});

	it("gives a file's history from the repo, newest first, with before and after", async () => {
		const store = localMemoryFiles({ root });
		let snap = await store.snapshot();
		await store.commit(
			snap,
			[{ path: "personal/a.md", content: "one\n" }],
			"Remember one",
		);
		snap = await store.snapshot();
		await store.commit(
			snap,
			[{ path: "personal/a.md", content: "one\ntwo\n" }],
			"Remember two",
		);
		const history = await store.history("personal/a.md", 5);
		expect(history.map((c) => c.message)).toEqual([
			"Remember two",
			"Remember one",
		]);
		expect(history[0]).toMatchObject({ before: "one\n", after: "one\ntwo\n" });
		expect(history[1]).toMatchObject({ before: null, after: "one\n" });
	});

	it("clear removes the notes and the repo", async () => {
		const store = localMemoryFiles({ root });
		const snap = await store.snapshot();
		await store.commit(
			snap,
			[{ path: "personal/a.md", content: "# a\n" }],
			"x",
		);
		await store.clear();
		expect((await store.snapshot()).files).toEqual({});
		expect(fs.existsSync(path.join(root, ".git"))).toBe(false);
	});
});
