import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	pendingStoreNotice,
	recordStoreNotice,
	showStoreNotice,
} from "./store-notice.ts";

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-notice-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("the damaged-store notice", () => {
	it("shows once, then is gone", async () => {
		recordStoreNotice(dir, { at: "2026-12-03T00:00:00Z", restored: true });
		const shown: string[] = [];
		const box = async (o: { message: string }) => {
			shown.push(o.message);
		};
		expect(await showStoreNotice(dir, box as never)).toBe(true);
		expect(await showStoreNotice(dir, box as never)).toBe(false);
		expect(shown).toEqual(["Your local chats were restored from a backup"]);
		expect(pendingStoreNotice(dir)).toBeNull();
	});

	it("survives a quit before it was shown", async () => {
		recordStoreNotice(dir, { at: "t", restored: false });
		expect(pendingStoreNotice(dir)).toEqual({ at: "t", restored: false });
		let message = "";
		await showStoreNotice(dir, (async (o: { message: string }) => {
			message = o.message;
		}) as never);
		expect(message).toBe("Your local chats were reset");
	});

	it("a box that throws keeps the notice for the next start", async () => {
		recordStoreNotice(dir, { at: "t", restored: true });
		await expect(
			showStoreNotice(dir, (async () => {
				throw new Error("no window");
			}) as never),
		).rejects.toThrow();
		expect(pendingStoreNotice(dir)).not.toBeNull();
	});

	it("nothing pending shows nothing", async () => {
		expect(await showStoreNotice(dir, (async () => undefined) as never)).toBe(
			false,
		);
	});
});
