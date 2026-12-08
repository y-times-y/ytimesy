import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { sessionWatchTargets } from "../../../../src/local-sessions/roots.ts";
import { diffIndex } from "./session-sync-core.ts";
import { snapshotTargets } from "./session-sync-files.ts";

let home: string;
beforeEach(() => {
	home = fs.mkdtempSync(path.join(os.tmpdir(), "yt-syncfiles-"));
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

const write = (relative: string, text = "{}\n") => {
	const file = path.join(home, relative);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, text);
	return file;
};

it("sees session files under the known places and nothing else", async () => {
	write(".claude/projects/-w-app/a.jsonl");
	write(".claude/projects/-w-app/notes.txt");
	write(".codex/sessions/2026/12/06/rollout-1.jsonl");
	write(".codex/sessions/2026/12/06/readme.md");
	write("Documents/unrelated.jsonl");
	const index = await snapshotTargets(sessionWatchTargets(home));
	expect(Object.keys(index)).toHaveLength(2);
});

it("a new file, a grown file and a removed file each show in the diff; an untouched home does not", async () => {
	const a = write(".claude/projects/-w-app/a.jsonl", "one\n");
	write(".claude/projects/-w-app/b.jsonl", "two\n");
	const targets = sessionWatchTargets(home);
	const first = await snapshotTargets(targets);
	expect(diffIndex(first, await snapshotTargets(targets)).same).toBe(true);
	fs.appendFileSync(a, "more\n");
	write(".claude/projects/-w-other/c.jsonl", "three\n");
	fs.rmSync(path.join(home, ".claude/projects/-w-app/b.jsonl"));
	expect(diffIndex(first, await snapshotTargets(targets))).toMatchObject({
		added: 1,
		changed: 1,
		removed: 1,
	});
});

it("treats a missing home as nothing found", async () => {
	const index = await snapshotTargets(
		sessionWatchTargets(path.join(home, "does-not-exist")),
	);
	expect(index).toEqual({});
});

it("sees the SQLite store of an agent and its write-ahead log", async () => {
	const db = write(".local/share/opencode/opencode.db", "x");
	write(".local/share/opencode/opencode.db-wal", "y");
	const targets = sessionWatchTargets(home);
	const first = await snapshotTargets(targets);
	expect(Object.keys(first)).toHaveLength(2);
	fs.appendFileSync(db, "more");
	expect(diffIndex(first, await snapshotTargets(targets)).changed).toBe(1);
});
