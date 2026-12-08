import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { folderIsPicked, folderKey } from "./folder-key.ts";

// A folder under a symlinked parent (macOS `/tmp` is `/private/tmp`; a home folder can sit behind a
// link): the picked list and the chat's folder compare equal whichever spelling each side holds.
let root: string;
let real: string;
let link: string;
beforeEach(() => {
	root = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "yt-folder-link-")),
	);
	real = path.join(root, "real");
	link = path.join(root, "link");
	fs.mkdirSync(path.join(real, "proj"), { recursive: true });
	fs.symlinkSync(real, link);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

it("a folder behind a symlinked parent is the same folder as its real path, both ways", () => {
	expect(folderKey(path.join(link, "proj"))).toBe(
		folderKey(path.join(real, "proj")),
	);
	expect(
		folderIsPicked([path.join(real, "proj")], path.join(link, "proj")),
	).toBe(true);
	expect(
		folderIsPicked([path.join(link, "proj")], path.join(real, "proj")),
	).toBe(true);
});

it("a folder that is gone from a symlinked parent still compares equal (the nearest parent is resolved)", () => {
	expect(
		folderIsPicked([path.join(real, "gone")], path.join(link, "gone")),
	).toBe(true);
});

it("another folder is not picked because a sibling is", () => {
	fs.mkdirSync(path.join(real, "other"));
	expect(
		folderIsPicked([path.join(link, "proj")], path.join(real, "other")),
	).toBe(false);
});
