import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
	HEAVY_COMPRESSED_BYTES,
	HEAVY_READ_BYTES,
	isHeavyRead,
} from "./heavy-read.ts";

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-heavy-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

it("a small transcript is not heavy, a small compressed rollout neither, a large one is", () => {
	const small = path.join(dir, "a.jsonl");
	fs.writeFileSync(small, "{}\n");
	expect(isHeavyRead({ location: small })).toBe(false);
	const compressed = path.join(dir, "old.jsonl.zst");
	fs.writeFileSync(compressed, "x");
	expect(isHeavyRead({ location: compressed })).toBe(false);
	fs.truncateSync(compressed, HEAVY_COMPRESSED_BYTES);
	expect(isHeavyRead({ location: compressed })).toBe(true);
});

it("a transcript of a hundred megabytes is heavy; one that is not there is not", () => {
	const big = path.join(dir, "big.jsonl");
	fs.closeSync(fs.openSync(big, "w"));
	fs.truncateSync(big, HEAVY_READ_BYTES);
	expect(isHeavyRead({ location: big })).toBe(true);
	expect(isHeavyRead({ location: path.join(dir, "gone.jsonl") })).toBe(false);
});

it("a shared database says nothing about one session's size", () => {
	const db = path.join(dir, "state.vscdb");
	fs.closeSync(fs.openSync(db, "w"));
	fs.truncateSync(db, HEAVY_READ_BYTES * 2);
	expect(isHeavyRead({ location: db })).toBe(false);
});
