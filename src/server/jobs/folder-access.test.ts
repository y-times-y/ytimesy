import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
	FOLDER_ACCESS_MESSAGE,
	FOLDER_STOPPED_MESSAGE,
	type FolderCheck,
} from "#/domain/folder-access";
import { checkFolderAccess, folderAccessNotice } from "./folder-access";
import { setFolderCheckSink } from "./local-failure-sink";

/** How the computer fails to start a child (undefined: it starts). */
const spawning = vi.hoisted(() => ({
	fail: undefined as undefined | { code: string; throws: boolean },
	calls: 0,
}));
vi.mock("node:child_process", async (original) => {
	const real = await original<typeof import("node:child_process")>();
	const { EventEmitter } = await import("node:events");
	const spawn = (...args: Parameters<typeof real.spawn>) => {
		spawning.calls++;
		const { fail } = spawning;
		if (!fail) return real.spawn(...args);
		const error = Object.assign(new Error(`spawn ${fail.code}`), {
			code: fail.code,
		});
		if (fail.throws) throw error;
		const child = Object.assign(new EventEmitter(), { kill: () => true });
		setImmediate(() => child.emit("error", error));
		return child;
	};
	return { ...real, spawn, default: { ...real, spawn } };
});

let base: string | undefined;
afterEach(() => {
	spawning.fail = undefined;
	spawning.calls = 0;
	setFolderCheckSink(null);
	if (base) {
		fs.chmodSync(base, 0o700);
		fs.rmSync(base, { recursive: true, force: true });
	}
	base = undefined;
});

const failingProbe = (words: string) => ({
	file: "/bin/sh",
	args: ["-c", `echo ${words} >&2; exit 1`],
});
const refusesRoot = process.getuid?.() !== 0 && process.platform !== "win32";
const recorded = () => {
	const checks: FolderCheck[] = [];
	setFolderCheckSink((check) => checks.push(check));
	return checks;
};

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

it.each([
	"Input/output error",
	"Resource temporarily unavailable",
	"something nobody has seen",
	"Operation not permitted",
])(
	"a probe that fails at once (%s) never blocks a folder that opens",
	async (words) => {
		base = fs.mkdtempSync(path.join(os.tmpdir(), "yt-access-"));
		expect(
			await checkFolderAccess(base, { probe: failingProbe(words) }),
		).toEqual({ ok: true });
	},
);

it.each([
	{ code: "EBADF", throws: true },
	{ code: "EAGAIN", throws: false },
])(
	"a child that cannot start ($code) never blocks a folder that opens",
	async (fail) => {
		base = fs.mkdtempSync(path.join(os.tmpdir(), "yt-access-"));
		spawning.fail = fail;
		expect(await checkFolderAccess(base)).toEqual({ ok: true });
		expect(spawning.calls).toBeGreaterThan(0);
	},
);

it("goes on when only the second probe succeeds", async () => {
	base = fs.mkdtempSync(path.join(os.tmpdir(), "yt-access-"));
	const look = async () => {
		throw Object.assign(new Error("x"), { code: "EMFILE" });
	};
	expect(
		await checkFolderAccess(base, {
			look,
			probe: {
				file: "/bin/sh",
				args: [
					"-c",
					"[ -e tried ] && exit 0; touch tried; echo Bad file descriptor >&2; exit 1",
				],
			},
		}),
	).toEqual({ ok: true });
	expect(fs.existsSync(path.join(base, "tried"))).toBe(true);
});

it("a computer that cannot look at all is not a permission problem", async () => {
	base = fs.mkdtempSync(path.join(os.tmpdir(), "yt-access-"));
	spawning.fail = { code: "EAGAIN", throws: false };
	const access = await checkFolderAccess(base, {
		look: async () => {
			throw Object.assign(new Error("x"), { code: "EMFILE" });
		},
	});
	expect(access).toEqual({ ok: false, reason: "failed" });
	expect(await folderAccessNotice(base, async () => access)).toBeNull();
});

it("one refusal that no other look confirms is not called a permission", async () => {
	base = fs.mkdtempSync(path.join(os.tmpdir(), "yt-access-"));
	spawning.fail = { code: "EAGAIN", throws: false };
	expect(
		await checkFolderAccess(base, {
			look: async () => {
				throw Object.assign(new Error("x"), { code: "EPERM" });
			},
		}),
	).toEqual({ ok: false, reason: "failed" });
});

it("stays bounded when the second look never answers", async () => {
	base = fs.mkdtempSync(path.join(os.tmpdir(), "yt-access-"));
	const started = Date.now();
	expect(
		await checkFolderAccess(base, {
			timeoutMs: 200,
			look: () => new Promise(() => {}),
			probe: failingProbe("Input/output error"),
		}),
	).toEqual({ ok: false, reason: "failed" });
	expect(Date.now() - started).toBeLessThan(3_000);
});

it.runIf(refusesRoot)("reports a really refused folder as denied", async () => {
	base = fs.mkdtempSync(path.join(os.tmpdir(), "yt-access-"));
	fs.chmodSync(base, 0o000);
	const access = await checkFolderAccess(base);
	expect(access).toEqual({ ok: false, reason: "denied" });
	expect((await folderAccessNotice(base, async () => access))?.message).toBe(
		FOLDER_ACCESS_MESSAGE,
	);
});

it.runIf(refusesRoot)(
	"a folder opened before and then refused says to reopen the app, not System Settings",
	async () => {
		base = fs.mkdtempSync(path.join(os.tmpdir(), "yt-access-"));
		expect(await checkFolderAccess(base)).toEqual({ ok: true });
		fs.chmodSync(base, 0o000);
		const access = await checkFolderAccess(base);
		expect(access).toEqual({ ok: false, reason: "stopped" });
		const notice = await folderAccessNotice(base, async () => access);
		expect(notice?.message).toBe(FOLDER_STOPPED_MESSAGE);
		expect(notice?.message).not.toMatch(/System Settings/);
	},
);

it.runIf(refusesRoot)(
	"records what each look found, never the folder",
	async () => {
		base = fs.mkdtempSync(path.join(os.tmpdir(), "yt-access-"));
		const checks = recorded();
		await checkFolderAccess(base);
		expect(checks).toEqual([]);
		await checkFolderAccess(base, {
			probe: failingProbe("Input/output error"),
		});
		fs.chmodSync(base, 0o000);
		await checkFolderAccess(base);
		expect(checks).toEqual([
			{
				outcome: "opened",
				probe: "EIO",
				look: "ok",
				openedBefore: true,
				ms: expect.any(Number),
			},
			{
				outcome: "stopped",
				probe: "EACCES",
				look: "EACCES",
				retry: "EACCES",
				openedBefore: true,
				ms: expect.any(Number),
			},
		]);
		expect(JSON.stringify(checks)).not.toContain(path.basename(base));
	},
);
