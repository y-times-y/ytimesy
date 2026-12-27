import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { diffPreviewHunks } from "#/domain/diff-preview";
import { committedChanges } from "./device-workspace.ts";

let repo: string;
const git = (...args: string[]) =>
	execFileSync("git", args, { cwd: repo, stdio: "pipe" });
const write = (name: string, content: string | Buffer) =>
	fs.writeFileSync(path.join(repo, name), content);
async function commit() {
	git("add", "-A");
	git("commit", "--quiet", "-m", "change");
	return committedChanges(repo);
}

beforeEach(() => {
	repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yt-diff-")));
	git("init", "--quiet", "-b", "main");
	git("config", "user.email", "t@example.com");
	git("config", "user.name", "t");
	write("README.md", "# hi\n");
	git("add", "-A");
	git("commit", "--quiet", "-m", "init");
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

it("a page with an embedded font shows its real edits, the giant line cut", async () => {
	const page = (font: string, title: string) =>
		`<html>\n<style>\nsrc: url(data:font/woff2;base64,${font});\n</style>\n<h1>${title}</h1>\n</html>\n`;
	write("page.html", page("A".repeat(75_000), "Old title"));
	await commit();
	write("page.html", page("B".repeat(75_000), "New title"));
	const [change] = await commit();
	expect(change).toMatchObject({ additions: 2, deletions: 2 });
	if (!change?.preview) throw new Error("the diff has no preview");
	expect(change.preview.length).toBeLessThan(5_000);
	const lines = diffPreviewHunks(change).flatMap((hunk) => hunk.lines);
	expect(lines).toContainEqual({
		kind: "add",
		text: "<h1>New title</h1>",
		oldNumber: null,
		newNumber: 5,
	});
	expect(
		lines.filter((line) => /more characters\)$/.test(line.text)),
	).toHaveLength(2);
});

it("a very long diff shows its first part", async () => {
	write(
		"lock.yaml",
		Array.from({ length: 9_000 }, (_, i) => `package-${i}: 1.0.0`).join("\n"),
	);
	const [change] = await commit();
	expect(change?.additions).toBe(9_000);
	if (!change?.preview) throw new Error("the diff has no preview");
	expect(change.preview.length).toBeLessThanOrEqual(60 * 1024);
	expect(diffPreviewHunks(change)[0]?.lines[0]?.text).toBe("package-0: 1.0.0");
});

it("a video has no diff, and says how big it is", async () => {
	write("clip.mp4", Buffer.alloc(2_000_000, 0));
	const [change] = await commit();
	expect(change).toMatchObject({
		path: "clip.mp4",
		change: "add",
		preview: null,
		size: 2_000_000,
	});
});
