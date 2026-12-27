import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { FOLDER_ACCESS_MESSAGE } from "#/domain/folder-access";
import { checkFolderAccess, folderAccessNotice } from "./folder-access";

let base: string | undefined;
afterEach(() => {
	if (base) fs.rmSync(base, { recursive: true, force: true });
	base = undefined;
});

it("passes a readable folder", async () => {
	base = fs.mkdtempSync(path.join(os.tmpdir(), "yt-access-"));
	expect(await checkFolderAccess(base)).toEqual({ ok: true });
});

it("reports a folder that is gone", async () => {
	base = fs.mkdtempSync(path.join(os.tmpdir(), "yt-access-"));
	expect(await checkFolderAccess(path.join(base, "gone"))).toEqual({
		ok: false,
		reason: "missing",
	});
});

it("gives up on a folder that stalls instead of waiting for it", async () => {
	base = fs.mkdtempSync(path.join(os.tmpdir(), "yt-access-"));
	const started = Date.now();
	const result = await checkFolderAccess(base, {
		timeoutMs: 250,
		probe: { file: "/bin/sleep", args: ["30"] },
	});
	expect(result).toEqual({ ok: false, reason: "timeout" });
	expect(Date.now() - started).toBeLessThan(3_000);
});

it("words a blocked folder for the person and says nothing for an open or missing one", async () => {
	expect(await folderAccessNotice("/x", async () => ({ ok: true }))).toBeNull();
	expect(
		await folderAccessNotice("/x", async () => ({
			ok: false,
			reason: "missing",
		})),
	).toBeNull();
	const notice = await folderAccessNotice("/x", async () => ({
		ok: false,
		reason: "timeout",
	}));
	expect(notice?.message).toBe(FOLDER_ACCESS_MESSAGE);
	expect(notice?.message).toMatch(/Files and Folders/);
	expect(notice?.detail.length).toBeGreaterThan(notice?.message.length ?? 0);
});

it("reports a refused folder as denied", async () => {
	base = fs.mkdtempSync(path.join(os.tmpdir(), "yt-access-"));
	expect(
		await checkFolderAccess(base, {
			probe: {
				file: "/bin/sh",
				args: ["-c", "echo Operation not permitted >&2; exit 1"],
			},
		}),
	).toEqual({ ok: false, reason: "denied" });
});

/** A probe that answers, but only after a while: a busy computer, not a permission prompt. */
const slowProbe = (seconds: number) => ({
	file: "/bin/sleep",
	args: [String(seconds)],
});

it("waits for a slow answer from a folder it has opened before, instead of blaming a permission", async () => {
	base = fs.mkdtempSync(path.join(os.tmpdir(), "yt-access-"));
	expect(await checkFolderAccess(base)).toEqual({ ok: true });
	expect(
		await checkFolderAccess(base, { timeoutMs: 100, probe: slowProbe(1) }),
	).toEqual({ ok: true });
});

it("waits for a new folder while the whole computer is slow", async () => {
	base = fs.mkdtempSync(path.join(os.tmpdir(), "yt-access-"));
	expect(
		await checkFolderAccess(base, {
			timeoutMs: 100,
			probe: slowProbe(1),
			// A folder no permission guards is as slow to answer.
			control: slowProbe(1.2),
		}),
	).toEqual({ ok: true });
});

it("calls a folder slow, not blocked, when it was open before and never answers", async () => {
	base = fs.mkdtempSync(path.join(os.tmpdir(), "yt-access-"));
	await checkFolderAccess(base);
	const slow = await checkFolderAccess(base, {
		timeoutMs: 100,
		slowMs: 400,
		probe: slowProbe(30),
	});
	expect(slow).toEqual({ ok: false, reason: "slow" });
	expect(await folderAccessNotice(base, async () => slow)).toBeNull();
});

it("still names a permission taken back from a folder that was open before", async () => {
	base = fs.mkdtempSync(path.join(os.tmpdir(), "yt-access-"));
	await checkFolderAccess(base);
	expect(
		await checkFolderAccess(base, {
			probe: {
				file: "/bin/sh",
				args: ["-c", "echo Operation not permitted >&2; exit 1"],
			},
		}),
	).toEqual({ ok: false, reason: "denied" });
});
