import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { devRecoveryDialogs } from "./dev-hooks.ts";
import {
	createKeyring,
	type KeyWrap,
	loadKeyring,
} from "./local/store-chats/keyring.ts";
import {
	openStoreKey,
	type RecoveryDialogs,
} from "./local/store-chats/setup.ts";

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-devrec-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const env = { YTIMESY_DEV_MOCK_KEYCHAIN: "1" };
const keychain: KeyWrap = {
	wrap: async (data) => Buffer.from(data),
	unwrap: async (sealed) => Buffer.from(sealed),
};
const native = () =>
	({
		showNewKey: vi.fn(async () => false),
		askRecoveryKey: vi.fn(async () => null),
	}) satisfies RecoveryDialogs;

it("an installed build gets the native dialogs untouched", () => {
	const fallback = native();
	expect(
		devRecoveryDialogs({ packaged: true, env, directory: dir }, fallback),
	).toBe(fallback);
	expect(
		devRecoveryDialogs({ packaged: false, env: {}, directory: dir }, fallback),
	).toBe(fallback);
});

it("a new store is confirmed at once, with no native dialog and the key in a 0600 file", async () => {
	const fallback = native();
	const key = await openStoreKey({
		encrypt: true,
		directory: dir,
		keychain,
		dialogs: devRecoveryDialogs(
			{ packaged: false, env, directory: dir },
			fallback,
		),
	});
	expect(key).not.toBeNull();
	expect(fallback.showNewKey).not.toHaveBeenCalled();
	// Windows has no POSIX permission bits.
	if (process.platform !== "win32")
		expect(
			fs.statSync(path.join(dir, "dev-recovery-key.txt")).mode & 0o777,
		).toBe(0o600);
	expect(await loadKeyring(dir, keychain)).toMatchObject({
		status: "ready",
		recoverySaved: true,
	});
});

it("a store never confirmed (the owner's case) is confirmed silently once and then stays quiet", async () => {
	await createKeyring(dir, keychain);
	expect(await loadKeyring(dir, keychain)).toMatchObject({
		recoverySaved: false,
	});
	for (let launch = 0; launch < 3; launch++) {
		const fallback = native();
		const key = await openStoreKey({
			encrypt: true,
			directory: dir,
			keychain,
			dialogs: devRecoveryDialogs(
				{ packaged: false, env, directory: dir },
				fallback,
			),
		});
		expect(key).not.toBeNull();
		expect(fallback.showNewKey).not.toHaveBeenCalled();
		expect(fallback.askRecoveryKey).not.toHaveBeenCalled();
	}
	expect(await loadKeyring(dir, keychain)).toMatchObject({
		recoverySaved: true,
	});
});

it("a locked store opens from the saved dev file; with no file the person is asked", async () => {
	const made = await createKeyring(dir, keychain);
	const gone: KeyWrap = {
		wrap: keychain.wrap,
		unwrap: async () => {
			throw new Error("keychain reset");
		},
	};
	const none = native();
	const first = await openStoreKey({
		directory: dir,
		keychain: gone,
		dialogs: devRecoveryDialogs({ packaged: false, env, directory: dir }, none),
	});
	expect(first).toBeNull();
	expect(none.askRecoveryKey).toHaveBeenCalledTimes(1);
	fs.writeFileSync(
		path.join(dir, "dev-recovery-key.txt"),
		made.recoveryKeyText,
	);
	const asked = native();
	const second = await openStoreKey({
		directory: dir,
		keychain: gone,
		dialogs: devRecoveryDialogs(
			{ packaged: false, env, directory: dir },
			asked,
		),
	});
	expect(second?.equals(made.dataKey)).toBe(true);
	expect(asked.askRecoveryKey).not.toHaveBeenCalled();
});

it("logs nothing", async () => {
	const spies = (["log", "info", "warn", "error"] as const).map((name) =>
		vi.spyOn(console, name).mockImplementation(() => undefined),
	);
	await openStoreKey({
		directory: dir,
		keychain,
		dialogs: devRecoveryDialogs(
			{ packaged: false, env, directory: dir },
			native(),
		),
	});
	for (const spy of spies) expect(spy).not.toHaveBeenCalled();
	vi.restoreAllMocks();
});
