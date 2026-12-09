import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLAIN_KEY, Sealer } from "./crypto.ts";
import { type DialogSurface, recoveryDialogs } from "./dialogs.ts";
import type { KeyWrap } from "./keyring.ts";
import { createKeyring, loadKeyring } from "./keyring.ts";
import {
	accountIdFromIdentity,
	localFirstEnabled,
	openStoreKey,
	type RecoveryDialogs,
	storeDirectory,
} from "./setup.ts";

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-setup-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const keychain = (secret: Buffer): KeyWrap => ({
	wrap: async (data) => {
		const nonce = crypto.randomBytes(12);
		const cipher = crypto.createCipheriv("aes-256-gcm", secret, nonce);
		return Buffer.concat([
			nonce,
			cipher.update(data),
			cipher.final(),
			cipher.getAuthTag(),
		]);
	},
	unwrap: async (sealed) => {
		const decipher = crypto.createDecipheriv(
			"aes-256-gcm",
			secret,
			sealed.subarray(0, 12),
		);
		decipher.setAuthTag(sealed.subarray(sealed.length - 16));
		return Buffer.concat([
			decipher.update(sealed.subarray(12, sealed.length - 16)),
			decipher.final(),
		]);
	},
});

describe("the flag and the account", () => {
	it("is off unless the account is listed", () => {
		expect(localFirstEnabled(undefined, "u1")).toBe(false);
		expect(localFirstEnabled("  ", "u1")).toBe(false);
		expect(localFirstEnabled("*", "u1")).toBe(true);
		expect(localFirstEnabled("u2, u1", "u1")).toBe(true);
		expect(localFirstEnabled("u2", "u1")).toBe(false);
		expect(localFirstEnabled("*", null)).toBe(false);
	});
	it("reads the user from a device identity and keeps the directory inside chats", () => {
		const payload = Buffer.from(
			JSON.stringify({ u: "user-1", d: "x" }),
		).toString("base64url");
		expect(accountIdFromIdentity(`ytdi1.${payload}.sig`)).toBe("user-1");
		expect(accountIdFromIdentity("garbage")).toBeNull();
		expect(storeDirectory("/data", "../../etc")).toBe(
			path.join("/data", "chats", "______etc"),
		);
	});
});

describe("the first-run recovery key flow", () => {
	it("keeps the store off and leaves nothing behind when the key is not confirmed saved", async () => {
		const dialogs: RecoveryDialogs = {
			showNewKey: async () => false,
			askRecoveryKey: async () => null,
		};
		expect(
			await openStoreKey({
				encrypt: true,
				directory: dir,
				keychain: keychain(crypto.randomBytes(32)),
				dialogs,
			}),
		).toBeNull();
		expect(fs.existsSync(path.join(dir, "keys.json"))).toBe(false);
	});

	it("opens once the key is saved, then never asks again", async () => {
		const secret = crypto.randomBytes(32);
		let shown = "";
		const dialogs: RecoveryDialogs = {
			showNewKey: async (key) => {
				shown = key;
				return true;
			},
			askRecoveryKey: async () => null,
		};
		const key = await openStoreKey({
			encrypt: true,
			directory: dir,
			keychain: keychain(secret),
			dialogs,
		});
		expect(key?.length).toBe(32);
		expect(shown).toMatch(/^YTY1-/);
		shown = "";
		expect(
			(
				await openStoreKey({
					encrypt: true,
					directory: dir,
					keychain: keychain(secret),
					dialogs,
				})
			)?.equals(key as Buffer),
		).toBe(true);
		expect(shown).toBe("");
	});

	it("a packaged app shows the recovery key once, persists recoverySaved, and never asks on later launches", async () => {
		const { devAutoRecoveryFile } = await import("../../dev-hooks.ts");
		// The dev auto-answer cannot exist in a packaged app, even with its env set.
		expect(
			devAutoRecoveryFile({
				packaged: true,
				env: {
					YTIMESY_DEV_AUTO_RECOVERY_FILE: path.join(dir, "auto.txt"),
				} as never,
			}),
		).toBeUndefined();
		const secret = crypto.randomBytes(32);
		let shows = 0;
		const dialogs: RecoveryDialogs = {
			showNewKey: async () => {
				shows++;
				return true;
			},
			askRecoveryKey: async () => null,
		};
		// First launch: one prompt, then the flag is on disk.
		await openStoreKey({
			encrypt: true,
			directory: dir,
			keychain: keychain(secret),
			dialogs,
		});
		expect(shows).toBe(1);
		const state = await loadKeyring(dir, keychain(secret));
		expect(state.status === "ready" && state.recoverySaved).toBe(true);
		// Five more launches (a fresh process each time): no prompt at all.
		for (let launch = 0; launch < 5; launch++)
			expect(
				await openStoreKey({
					encrypt: true,
					directory: dir,
					keychain: keychain(secret),
					dialogs,
				}),
			).not.toBeNull();
		expect(shows).toBe(1);
	});

	it("a quit before the key was confirmed makes a new recovery key for the same data", async () => {
		const secret = crypto.randomBytes(32);
		const first = await openStoreKey({
			encrypt: true,
			directory: dir,
			keychain: keychain(secret),
			// The app is quit while the dialog is open: the promise never settles; model it as a throw.
			dialogs: {
				showNewKey: async () => {
					throw new Error("quit");
				},
				askRecoveryKey: async () => null,
			},
		}).catch(() => "quit");
		expect(first).toBe("quit");
		expect(await loadKeyring(dir, keychain(secret))).toMatchObject({
			recoverySaved: false,
		});
		let shown = "";
		const again = await openStoreKey({
			encrypt: true,
			directory: dir,
			keychain: keychain(secret),
			dialogs: {
				showNewKey: async (k) => {
					shown = k;
					return true;
				},
				askRecoveryKey: async () => null,
			},
		});
		expect(again?.length).toBe(32);
		expect(shown).toMatch(/^YTY1-/);
		expect(await loadKeyring(dir, keychain(secret))).toMatchObject({
			recoverySaved: true,
		});
	});

	it("a reset keychain asks for the recovery key, rejects wrong ones, and re-wraps on the right one", async () => {
		let recovery = "";
		const created = await openStoreKey({
			encrypt: true,
			directory: dir,
			keychain: keychain(crypto.randomBytes(32)),
			dialogs: {
				showNewKey: async (k) => {
					recovery = k;
					return true;
				},
				askRecoveryKey: async () => null,
			},
		});
		const reset = keychain(crypto.randomBytes(32));
		const attempts = [
			"YTY1-AAAA-BBBB",
			recovery.slice(0, 10) +
				(recovery[10] === "A" ? "B" : "A") +
				recovery.slice(11),
			recovery,
		];
		const problems: (string | undefined)[] = [];
		const key = await openStoreKey({
			encrypt: true,
			directory: dir,
			keychain: reset,
			dialogs: {
				showNewKey: async () => false,
				askRecoveryKey: async (problem) => {
					problems.push(problem);
					return attempts.shift() ?? null;
				},
			},
		});
		expect(key?.equals(created as Buffer)).toBe(true);
		expect(problems[0]).toBeUndefined();
		expect(problems[1]).toBeTruthy();
		expect(problems[2]).toBeTruthy();
		// Wrapped under the new keychain: the next start needs no key.
		expect(await loadKeyring(dir, reset)).toMatchObject({ status: "ready" });
	});

	it("declining to enter the key keeps the store off and the key file as it was", async () => {
		await openStoreKey({
			encrypt: true,
			directory: dir,
			keychain: keychain(crypto.randomBytes(32)),
			dialogs: {
				showNewKey: async () => true,
				askRecoveryKey: async () => null,
			},
		});
		const before = fs.readFileSync(path.join(dir, "keys.json"), "utf8");
		const result = await openStoreKey({
			encrypt: true,
			directory: dir,
			keychain: keychain(crypto.randomBytes(32)),
			dialogs: {
				showNewKey: async () => false,
				askRecoveryKey: async () => null,
			},
		});
		expect(result).toBeNull();
		expect(fs.readFileSync(path.join(dir, "keys.json"), "utf8")).toBe(before);
	});
});

describe("a lost key file never starts a new key over existing chats", () => {
	const make = async (secret: Buffer) => {
		await openStoreKey({
			encrypt: true,
			directory: dir,
			keychain: keychain(secret),
			dialogs: {
				showNewKey: async () => true,
				askRecoveryKey: async () => null,
			},
		});
		fs.writeFileSync(path.join(dir, "chats.db"), "sealed-rows");
	};
	const refusing = (seen: string[]): RecoveryDialogs => ({
		showNewKey: async () => {
			seen.push("new-key");
			return true;
		},
		askRecoveryKey: async () => null,
		showKeyLost: async (why) => {
			seen.push(why);
		},
	});

	it("a deleted keys.json beside chats.db: no new key, a notice, the data untouched", async () => {
		const secret = crypto.randomBytes(32);
		await make(secret);
		fs.rmSync(path.join(dir, "keys.json"));
		fs.rmSync(path.join(dir, "keys.json.bak"), { force: true });
		const seen: string[] = [];
		expect(
			await openStoreKey({
				encrypt: true,
				directory: dir,
				keychain: keychain(secret),
				dialogs: refusing(seen),
			}),
		).toBeNull();
		expect(seen).toEqual(["missing"]);
		expect(fs.existsSync(path.join(dir, "keys.json"))).toBe(false);
		expect(fs.readFileSync(path.join(dir, "chats.db"), "utf8")).toBe(
			"sealed-rows",
		);
	});

	it("an unparsable keys.json is treated the same, and is not overwritten", async () => {
		const secret = crypto.randomBytes(32);
		await make(secret);
		fs.rmSync(path.join(dir, "keys.json.bak"), { force: true });
		fs.writeFileSync(path.join(dir, "keys.json"), "{ not json");
		const seen: string[] = [];
		expect(
			await openStoreKey({
				encrypt: true,
				directory: dir,
				keychain: keychain(secret),
				dialogs: refusing(seen),
			}),
		).toBeNull();
		expect(seen).toEqual(["unreadable"]);
		expect(fs.readFileSync(path.join(dir, "keys.json"), "utf8")).toBe(
			"{ not json",
		);
	});

	it("a damaged keys.json is restored from its copy and the store opens", async () => {
		const secret = crypto.randomBytes(32);
		await make(secret);
		fs.writeFileSync(path.join(dir, "keys.json"), "");
		const seen: string[] = [];
		const key = await openStoreKey({
			encrypt: true,
			directory: dir,
			keychain: keychain(secret),
			dialogs: refusing(seen),
		});
		expect(key?.length).toBe(32);
		expect(seen).toEqual([]);
		expect(await loadKeyring(dir, keychain(secret))).toMatchObject({
			status: "ready",
		});
	});

	it("only chat backups left counts as existing data", async () => {
		fs.mkdirSync(path.join(dir, "backups"));
		fs.writeFileSync(path.join(dir, "backups", "chats-20261201.db"), "x");
		const seen: string[] = [];
		expect(
			await openStoreKey({
				encrypt: true,
				directory: dir,
				keychain: keychain(crypto.randomBytes(32)),
				dialogs: refusing(seen),
			}),
		).toBeNull();
		expect(seen).toEqual(["missing"]);
	});

	it("with no chats at all a new key is still made", async () => {
		const seen: string[] = [];
		const key = await openStoreKey({
			encrypt: true,
			directory: dir,
			keychain: keychain(crypto.randomBytes(32)),
			dialogs: refusing(seen),
		});
		expect(key?.length).toBe(32);
		expect(seen).toEqual(["new-key"]);
	});
});

describe("the key file is written durably", () => {
	it("fsyncs the file before the rename and the directory after", async () => {
		const calls: string[] = [];
		const realFsync = fs.fsyncSync;
		const realRename = fs.renameSync;
		const spyFsync = vi.spyOn(fs, "fsyncSync").mockImplementation((fd) => {
			calls.push("fsync");
			return realFsync(fd);
		});
		const spyRename = vi.spyOn(fs, "renameSync").mockImplementation((a, b) => {
			calls.push("rename");
			return realRename(a, b);
		});
		try {
			await createKeyring(dir, keychain(crypto.randomBytes(32)));
		} finally {
			spyFsync.mockRestore();
			spyRename.mockRestore();
		}
		expect(calls.indexOf("fsync")).toBeLessThan(calls.indexOf("rename"));
		expect(calls.lastIndexOf("fsync")).toBeGreaterThan(calls.indexOf("rename"));
	});
});

describe("the native dialogs' proof that the key was saved", () => {
	function surface(script: {
		message: (number | (() => number))[];
		save?: string | null;
		open?: string | null;
	}) {
		const files = new Map<string, string>();
		let clipboard = "";
		const messages: string[] = [];
		const s: DialogSurface = {
			message: async ({ detail }) => {
				messages.push(detail);
				const next = script.message.shift();
				if (next === undefined) throw new Error("script ran out");
				return typeof next === "function" ? next() : next;
			},
			saveFile: async () => script.save ?? null,
			openFile: async () => script.open ?? null,
			readClipboard: () => clipboard,
			writeClipboard: (text) => {
				clipboard = text;
			},
			clearClipboard: () => {
				clipboard = "";
			},
			writeFile: (p, t) => void files.set(p, t),
			readFile: (p) => {
				const text = files.get(p);
				if (text === undefined) throw new Error("no file");
				return text;
			},
		};
		return {
			s,
			files,
			messages,
			setClipboard: (t: string) => (clipboard = t),
			get clipboard() {
				return clipboard;
			},
		};
	}

	// A real key for these (the checksum is checked).
	const real = async () => {
		let key = "";
		await openStoreKey({
			encrypt: true,
			directory: fs.mkdtempSync(path.join(os.tmpdir(), "yt-real-")),
			keychain: keychain(crypto.randomBytes(32)),
			dialogs: {
				showNewKey: async (k) => {
					key = k;
					return true;
				},
				askRecoveryKey: async () => null,
			},
		});
		return key;
	};

	it("is proven by the saved file: save, then 'I have saved it', then choose the file", async () => {
		const key = await real();
		const t = surface({
			message: [1, 2, 1],
			save: "/saved/key.txt",
			open: "/saved/key.txt",
		});
		expect(await recoveryDialogs(t.s).showNewKey(key)).toBe(true);
		expect(t.files.get("/saved/key.txt")).toContain(key);
		expect(t.messages[0]).toContain(key);
	});

	it("is proven by the clipboard only after it was cleared", async () => {
		const key = await real();
		let seenAtCheck = "unset";
		const t: ReturnType<typeof surface> = surface({
			message: [
				0, // copy
				2, // "I have saved it"
				() => {
					// The clipboard was cleared; the key comes back from where it was saved.
					seenAtCheck = t.clipboard;
					t.setClipboard(key);
					return 0; // check my clipboard
				},
			],
		});
		expect(await recoveryDialogs(t.s).showNewKey(key)).toBe(true);
		expect(seenAtCheck).toBe("");
	});

	it("a wrong clipboard is refused and 'Go back' returns to the key", async () => {
		const key = await real();
		const t = surface({
			message: [2, 0, 2, 2, 1],
			save: "/k.txt",
			open: "/k.txt",
		});
		// 2: "I have saved it"; 0: check clipboard (empty: refused); 2: go back; 2: saved it again; 1: choose file (none saved) ...
		const dialogs = recoveryDialogs(t.s);
		await expect(dialogs.showNewKey(key)).rejects.toThrow("script ran out");
		expect(
			t.messages.some((m) => m.includes("That is not your recovery key.")),
		).toBe(true);
	});

	it("takes the recovery key from the clipboard or a file, and 'Not now' keeps the store off", async () => {
		const key = await real();
		const a = surface({ message: [0] });
		a.setClipboard(key);
		expect(await recoveryDialogs(a.s).askRecoveryKey()).toBe(key);
		const b = surface({ message: [1], open: "/f.txt" });
		b.files.set("/f.txt", `ytimesy recovery key\n\n${key}\n\nKeep this.`);
		expect(await recoveryDialogs(b.s).askRecoveryKey()).toBe(key);
		expect(
			await recoveryDialogs(surface({ message: [2] }).s).askRecoveryKey(),
		).toBeNull();
	});
});

describe("a plain store (the default)", () => {
	const never: RecoveryDialogs = {
		showNewKey: async () => {
			throw new Error("no dialog for a plain store");
		},
		askRecoveryKey: async () => {
			throw new Error("no dialog for a plain store");
		},
	};
	it("opens a new store with no key, no dialog and no keychain use, and again on the next launch", async () => {
		const wrap = keychain(crypto.randomBytes(32));
		const used = vi.fn();
		const kc: KeyWrap = {
			wrap: async (d) => (used(), wrap.wrap(d)),
			unwrap: async (d) => (used(), wrap.unwrap(d)),
		};
		expect(
			await openStoreKey({ directory: dir, keychain: kc, dialogs: never }),
		).toEqual(PLAIN_KEY);
		fs.writeFileSync(path.join(dir, "chats.db"), "x");
		expect(
			await openStoreKey({ directory: dir, keychain: kc, dialogs: never }),
		).toEqual(PLAIN_KEY);
		expect(used).not.toHaveBeenCalled();
		expect(fs.existsSync(path.join(dir, "keys.json"))).toBe(false);
	});
	it("writes readable text, and still opens records an encrypted store wrote", () => {
		const plain = new Sealer(PLAIN_KEY);
		const record = plain.seal("hello there", "a");
		expect(record.toString("utf8")).toContain("hello there");
		expect(plain.open(record, "a")).toBe("hello there");
		const key = crypto.randomBytes(32);
		const old = new Sealer(key).seal("kept", "b");
		expect(old.toString("utf8")).not.toContain("kept");
		expect(new Sealer(key).open(old, "b")).toBe("kept");
		expect(new Sealer(key).open(record, "a")).toBe("hello there");
	});
	it("leaves an encrypted store encrypted", async () => {
		const kc = keychain(crypto.randomBytes(32));
		const created = await createKeyring(dir, kc);
		const { markRecoverySaved } = await import("./keyring.ts");
		markRecoverySaved(dir);
		const key = await openStoreKey({
			directory: dir,
			keychain: kc,
			dialogs: never,
		});
		expect(key).toEqual(created.dataKey);
		expect(key?.equals(PLAIN_KEY)).toBe(false);
	});
});
