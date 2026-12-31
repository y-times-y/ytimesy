import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import {
	canonicalJson,
	formatRecoveryKey,
	parseRecoveryKey,
} from "./crypto.ts";
import {
	createKeyring,
	type KeyWrap,
	loadKeyring,
	markRecoverySaved,
	unlockWithRecoveryKey,
} from "./keyring.ts";
import { checkChat, compareChat, storeCheck } from "./parity.ts";
import { ChatStore } from "./store.ts";

let dir: string;
const KEY = crypto.randomBytes(32);
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-chatstore-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const item = (id: string, kind = "agentMessage", text = id) =>
	({ kind, id, text }) as unknown as SessionItem;
const tool = (id: string, status: string) =>
	({
		kind: "dynamicToolCall",
		id,
		tool: "bash",
		status,
	}) as unknown as SessionItem;

function seed(store: ChatStore, chat = "c1", turn = "t1") {
	store.receiveTurn({
		chatId: chat,
		turnId: turn,
		epoch: "e1",
		fromId: "u1",
		items: [item("u1", "userMessage", "SECRET-PROMPT")],
		messages: [{ role: "user", content: "SECRET-PROMPT" }],
		messagesFrom: 0,
	});
}

describe("the store", () => {
	it("writes a turn, pages it back, and keeps content out of the file", () => {
		const store = ChatStore.open(dir, KEY);
		seed(store);
		store.appendProgress("c1", "t1", "u1", [
			item("u1", "userMessage", "SECRET-PROMPT"),
			item("a1", "agentMessage", "SECRET-ANSWER partial"),
		]);
		store.checkpoint({
			chatId: "c1",
			turnId: "t1",
			fromId: "u1",
			items: [
				item("u1", "userMessage", "SECRET-PROMPT"),
				item("a1", "agentMessage", "SECRET-ANSWER"),
			],
			messages: [
				{ role: "user", content: "SECRET-PROMPT" },
				{ role: "assistant", content: "SECRET-ANSWER" },
			],
			messagesFrom: 0,
		});
		store.finalizeTurn({
			chatId: "c1",
			turnId: "t1",
			state: "completed",
			fromId: "u1",
			items: [
				item("u1", "userMessage", "SECRET-PROMPT"),
				item("a1", "agentMessage", "SECRET-ANSWER"),
				item("a2", "agentMessage", "done"),
			],
		});
		expect(
			store.items("c1").map((row) => (row.item as { id: string }).id),
		).toEqual(["u1", "a1", "a2"]);
		expect(store.messages("c1")).toHaveLength(2);
		expect(store.turns()).toEqual([
			{ id: "t1", chatId: "c1", state: "completed", runAttempts: 0 },
		]);
		expect(store.chats()[0]).toMatchObject({
			state: "idle",
			incomplete: false,
		});
		expect(store.integrity()).toBe("ok");
		store.close();
		// The file (and its WAL) hold no content, but plain ids and kinds.
		for (const name of fs.readdirSync(dir)) {
			const file = path.join(dir, name);
			if (fs.statSync(file).isFile()) {
				const bytes = fs.readFileSync(file).toString("latin1");
				expect(bytes).not.toContain("SECRET-PROMPT");
				expect(bytes).not.toContain("SECRET-ANSWER");
			}
		}
	});

	it("writes only the rows that changed and bumps their revision", () => {
		const store = ChatStore.open(dir, KEY);
		seed(store);
		store.appendProgress("c1", "t1", "u1", [
			item("u1", "userMessage", "SECRET-PROMPT"),
			item("a1", "agentMessage", "one"),
		]);
		const before = store.itemSummaries("c1");
		store.appendProgress("c1", "t1", "u1", [
			item("u1", "userMessage", "SECRET-PROMPT"),
			item("a1", "agentMessage", "one two"),
		]);
		const after = store.itemSummaries("c1");
		expect(after[0]?.rev).toBe(before[0]?.rev);
		expect(after[1]?.rev).toBeGreaterThan(before[1]?.rev ?? 0);
		expect(after[1]?.hash).not.toBe(before[1]?.hash);
		store.close();
	});

	it("keeps an earlier turn's items and replaces a later turn's list in place", () => {
		const store = ChatStore.open(dir, KEY);
		seed(store, "c1", "t1");
		store.finalizeTurn({
			chatId: "c1",
			turnId: "t1",
			state: "completed",
			fromId: "u1",
			items: [item("u1", "userMessage"), item("a1")],
		});
		store.receiveTurn({
			chatId: "c1",
			turnId: "t2",
			epoch: "e1",
			fromId: "u2",
			items: [item("u2", "userMessage")],
			messages: [],
			messagesFrom: 0,
		});
		store.appendProgress("c1", "t2", "u2", [
			item("u2", "userMessage"),
			item("b1"),
			item("b2"),
		]);
		// The server compacted the turn's own items.
		store.checkpoint({
			chatId: "c1",
			turnId: "t2",
			fromId: "u2",
			items: [item("u2", "userMessage"), item("b1")],
			messages: [],
			messagesFrom: 0,
		});
		expect(
			store.items("c1").map((row) => (row.item as { id: string }).id),
		).toEqual(["u1", "a1", "u2", "b1"]);
		store.close();
	});

	it("refuses a record moved to another place or opened under another key", () => {
		const store = ChatStore.open(dir, KEY);
		seed(store);
		store.close();
		const raw = new DatabaseSync(path.join(dir, "chats.db"));
		raw.exec("update item set position=5 where chat_id='c1' and position=0");
		raw.close();
		const moved = ChatStore.open(dir, KEY);
		expect(() => moved.items("c1")).toThrow();
		expect(moved.undecryptable()).toBe(1);
		moved.close();
		const wrongKey = ChatStore.open(dir, crypto.randomBytes(32));
		expect(() => wrongKey.items("c1")).toThrow();
		wrongKey.close();
	});

	it("migrates a database forward once and rotates daily backups", () => {
		let now = Date.UTC(2026, 11, 1);
		const store = ChatStore.open(dir, KEY, { now: () => now, backupsKept: 2 });
		seed(store);
		// Opening never copies the database (that is seconds on a large store, on
		// the way to the first chat): the first daily backup is asked for later.
		expect(fs.existsSync(path.join(dir, "backups"))).toBe(false);
		expect(store.backup()).toBe("chats-20261201.db");
		expect(fs.readdirSync(path.join(dir, "backups"))).toEqual([
			"chats-20261201.db",
		]);
		for (const day of [2, 3, 4]) {
			now = Date.UTC(2026, 11, day);
			expect(store.backup()).toBe(
				`chats-202612${String(day).padStart(2, "0")}.db`,
			);
		}
		expect(store.backup()).toBeNull();
		expect(fs.readdirSync(path.join(dir, "backups"))).toEqual([
			"chats-20261203.db",
			"chats-20261204.db",
		]);
		store.close();
		const raw = new DatabaseSync(path.join(dir, "chats.db"));
		expect(raw.prepare("select version from migrations").all()).toEqual([
			{ version: 1 },
			{ version: 2 },
			{ version: 3 },
			{ version: 4 },
			{ version: 5 },
			{ version: 6 },
			{ version: 7 },
			{ version: 8 },
			{ version: 9 },
		]);
		raw.close();
	});

	it("sets a damaged database aside and restores the newest backup", () => {
		const store = ChatStore.open(dir, KEY);
		seed(store);
		store.backup();
		store.close();
		// Damage the file past repair.
		const file = path.join(dir, "chats.db");
		for (const suffix of ["-wal", "-shm"])
			fs.rmSync(file + suffix, { force: true });
		const bytes = fs.readFileSync(file);
		for (let i = 4096; i < bytes.length; i += 97) bytes[i] = 0xff;
		fs.writeFileSync(file, bytes);
		const reopened = ChatStore.open(dir, KEY);
		expect(reopened.info.setAside).toBeTruthy();
		expect(reopened.info.restoredFrom).toBe(
			fs.readdirSync(path.join(dir, "backups")).sort().at(-1),
		);
		expect(reopened.integrity()).toBe("ok");
		reopened.close();
	});

	it("stores canvases and blobs sealed", () => {
		const store = ChatStore.open(dir, KEY);
		store.putCanvas("c1", "cv", 3, { title: "SECRET-CANVAS" });
		expect(store.canvas("c1", "cv")).toEqual({ title: "SECRET-CANVAS" });
		const hash = store.putBlob(Buffer.from("SECRET-BLOB"), "text/plain");
		expect(store.blob(hash)?.toString()).toBe("SECRET-BLOB");
		const onDisk = fs.readFileSync(
			path.join(dir, "blobs", hash.slice(0, 2), hash),
			"latin1",
		);
		expect(onDisk).not.toContain("SECRET-BLOB");
		expect(store.blob("../../etc/passwd")).toBeNull();
		store.close();
	});
});

describe("the sealed inbox", () => {
	const bytes = (text: string) => new TextEncoder().encode(text);
	it("keeps a message from another device durably, sealed, once per message id", () => {
		const store = ChatStore.open(dir, KEY);
		expect(
			store.storeInboxMessage({
				chatId: "c1",
				messageId: "m1",
				plaintext: bytes("SECRET-PHONE-TEXT"),
			}),
		).toBe("stored");
		// A redelivery after a lost ack is a no-op.
		expect(
			store.storeInboxMessage({
				chatId: "c1",
				messageId: "m1",
				plaintext: bytes("SECRET-PHONE-TEXT"),
			}),
		).toBe("duplicate");
		expect(store.inboxMessages()).toMatchObject([
			{ chatId: "c1", messageId: "m1" },
		]);
		expect(new TextDecoder().decode(store.inboxMessages()[0]?.plaintext)).toBe(
			"SECRET-PHONE-TEXT",
		);
		store.close();
		// Survives a restart, and the content is not readable in the file.
		const next = ChatStore.open(dir, KEY);
		expect(next.inboxMessages()).toHaveLength(1);
		next.close();
		const onDisk = fs
			.readdirSync(dir)
			.filter((name) => name.endsWith(".db") || name.endsWith("-wal"))
			.map((name) => fs.readFileSync(path.join(dir, name)).toString("latin1"))
			.join("");
		expect(onDisk).not.toContain("SECRET-PHONE-TEXT");
	});
	it("lists messages in the order they arrived, whatever their ids", () => {
		const store = ChatStore.open(dir, KEY);
		for (const id of ["zz", "aa", "mm"])
			store.storeInboxMessage({
				chatId: "c1",
				messageId: id,
				plaintext: bytes(id),
			});
		expect(store.inboxMessages().map((m) => m.messageId)).toEqual([
			"zz",
			"aa",
			"mm",
		]);
		store.close();
	});
	it("removes a message once it is taken", () => {
		const store = ChatStore.open(dir, KEY);
		store.storeInboxMessage({
			chatId: "c1",
			messageId: "m1",
			plaintext: bytes("x"),
		});
		store.removeInboxMessage("m1");
		expect(store.inboxMessages()).toEqual([]);
		store.close();
	});
});

describe("the tool journal", () => {
	it("claims once, answers a repeat, and never replays a call of an earlier run", () => {
		const store = ChatStore.open(dir, KEY);
		expect(store.claimCall("c1", "r1", "e1")).toEqual({ kind: "claimed" });
		expect(store.claimCall("c1", "r1", "e1")).toEqual({ kind: "processing" });
		expect(store.callIsProcessing("c1", "r1", "e1")).toBe(true);
		store.completeCall("c1", { id: "r1", ok: true, result: "SECRET" });
		expect(store.claimCall("c1", "r1", "e1")).toEqual({
			kind: "done",
			response: { id: "r1", ok: true, result: "SECRET" },
		});
		expect(store.claimCall("c1", "r2", "e1")).toEqual({ kind: "claimed" });
		store.close();
		// A new launch finds r2 unanswered: closed as interrupted, not claimed again.
		const next = ChatStore.open(dir, KEY);
		const answer = next.claimCall("c1", "r2", "e2");
		expect(answer).toMatchObject({
			kind: "done",
			response: { id: "r2", ok: false },
		});
		expect(next.claimCall("c1", "r2", "e2").kind).toBe("done");
		next.close();
	});
});

describe("recovery after a crash", () => {
	const userItem = () =>
		({
			...item("u1", "userMessage", "SECRET-PROMPT"),
			timing: { startedAt: 1000 },
		}) as unknown as SessionItem;
	function crashedTurn() {
		const store = ChatStore.open(dir, KEY);
		store.receiveTurn({
			chatId: "c1",
			turnId: "t1",
			epoch: "e1",
			fromId: "u1",
			items: [userItem()],
			messages: [],
			messagesFrom: 0,
		});
		store.appendProgress("c1", "t1", "u1", [
			userItem(),
			item("a1", "agentMessage", "partial answer"),
			tool("t1:call", "inProgress"),
		]);
		store.claimCall("c1", "call", "e1");
		store.close();
	}

	it("settles an orphaned turn as interrupted: not running, partial answer kept, tool items failed, a stopped notice closes it", () => {
		crashedTurn();
		const next = ChatStore.open(dir, KEY);
		// The same launch (epoch) is not an orphan.
		expect(next.recoverOrphans("e1")).toEqual({
			turns: 0,
			interruptedCalls: 0,
			settledItems: 0,
			settled: [],
		});
		expect(next.recoverOrphans("e2")).toEqual({
			turns: 1,
			interruptedCalls: 1,
			settledItems: 1,
			settled: [{ chatId: "c1", turnId: "t1" }],
		});
		expect(next.turns()[0]).toMatchObject({
			state: "interrupted",
			runAttempts: 1,
		});
		// Nothing waits on this chat: a queued message starts.
		expect(next.chats()[0]?.state).toBe("idle");
		const items = next.items("c1").map((row) => row.item) as unknown as {
			id: string;
			kind: string;
			status?: string;
			stopped?: boolean;
			text?: string;
			timing?: { completedAt?: number };
		}[];
		expect(items.map((entry) => entry.id)).toEqual([
			"u1",
			"a1",
			"t1:call",
			"t1:interrupted",
		]);
		expect(items[1]?.text).toBe("partial answer");
		expect(items[2]?.status).toBe("failed");
		expect(items[3]).toMatchObject({ kind: "notice", stopped: true });
		// The turn's clock stops.
		expect(items[0]?.timing?.completedAt).toBeGreaterThanOrEqual(1000);
		// Idempotent: no second notice.
		expect(next.recoverOrphans("e2").turns).toBe(0);
		expect(next.items("c1")).toHaveLength(4);
		next.close();
	});

	it("settles a running turn of this launch that no run holds any more (the sidebar follows the store)", () => {
		let now = 10_000;
		const store = ChatStore.open(dir, KEY, { now: () => now });
		store.receiveTurn({
			chatId: "c1",
			turnId: "t1",
			epoch: "e1",
			fromId: "u1",
			items: [userItem()],
			messages: [],
			messagesFrom: 0,
		});
		store.receiveTurn({
			chatId: "c2",
			turnId: "t2",
			epoch: "e1",
			fromId: "u1",
			items: [userItem()],
			messages: [],
			messagesFrom: 0,
		});
		// Too young: a run may be about to write.
		now = 10_500;
		expect(
			store.recoverOrphans("e1", { live: new Set(["t2"]), olderThanMs: 60_000 })
				.turns,
		).toBe(0);
		now = 100_000;
		const swept = store.recoverOrphans("e1", {
			live: new Set(["t2"]),
			olderThanMs: 60_000,
		});
		// Only the turn no run holds.
		expect(swept.settled).toEqual([{ chatId: "c1", turnId: "t1" }]);
		expect(store.chats().find((chat) => chat.id === "c1")?.state).toBe("idle");
		expect(store.chats().find((chat) => chat.id === "c2")?.state).toBe(
			"running",
		);
		expect(
			store.items("c1").map((row) => (row.item as { kind: string }).kind),
		).toEqual(["userMessage", "notice"]);
		store.close();
	});

	it("settles what an earlier build left: a resumable turn and a chat marked interrupted", () => {
		crashedTurn();
		const raw = new DatabaseSync(path.join(dir, "chats.db"));
		raw.exec(
			"update turn set state='resumable'; update chat set state='interrupted'",
		);
		raw.close();
		const next = ChatStore.open(dir, KEY);
		expect(next.recoverOrphans("e2").turns).toBe(1);
		expect(next.turns()[0]?.state).toBe("interrupted");
		expect(next.chats()[0]?.state).toBe("idle");
		next.close();
	});
});

describe("the parity checker", () => {
	it("agrees on equal content whatever the key order, and names each kind of drift", () => {
		const store = ChatStore.open(dir, KEY);
		seed(store);
		store.finalizeTurn({
			chatId: "c1",
			turnId: "t1",
			state: "completed",
			fromId: "u1",
			items: [item("u1", "userMessage", "SECRET-PROMPT"), item("a1")],
		});
		// The server's jsonb returns keys in another order.
		const server = [
			{ item: { text: "SECRET-PROMPT", id: "u1", kind: "userMessage" } },
			{ item: { text: "a1", kind: "agentMessage", id: "a1" } },
		];
		expect(compareChat(store, "c1", server)).toMatchObject({
			ok: true,
			alignedAt: 0,
			missingLocal: 0,
		});
		// A chat from before the store: the local copy starts later.
		expect(
			compareChat(store, "c1", [{ item: item("old") }, ...server]),
		).toMatchObject({ ok: true, alignedAt: 1 });
		expect(
			compareChat(store, "c1", [
				server[0] as never,
				{ item: item("a1", "agentMessage", "changed") },
			]),
		).toMatchObject({ ok: false, contentMismatches: 1 });
		expect(compareChat(store, "c1", [server[0] as never])).toMatchObject({
			ok: false,
			extraLocal: 1,
		});
		expect(
			compareChat(store, "c1", [...server, { item: item("a2") }]),
		).toMatchObject({ ok: false, missingLocal: 1 });
		expect(
			compareChat(store, "c1", [...server, { item: item("a2") }], {
				allowServerAhead: true,
			}).ok,
		).toBe(true);
		expect(compareChat(store, "c1", [{ item: item("zzz") }])).toMatchObject({
			ok: false,
			alignedAt: null,
		});
		store.setIncomplete("c1", "write failed: progress");
		expect(compareChat(store, "c1", server)).toMatchObject({
			ok: false,
			incomplete: true,
		});
		expect(storeCheck(store)).toMatchObject({
			integrity: "ok",
			chats: 1,
			incompleteChats: 1,
			ok: false,
		});
		// The summary names no content.
		expect(JSON.stringify(storeCheck(store))).not.toContain("SECRET");
		store.close();
	});

	it("counts a check that was run as compared (the developer command records into its copy)", async () => {
		const store = ChatStore.open(dir, KEY);
		seed(store);
		expect(storeCheck(store)).toMatchObject({
			parityOk: 0,
			parityUnchecked: 1,
		});
		store.finalizeTurn({
			chatId: "c1",
			turnId: "t1",
			state: "completed",
			fromId: "u1",
			items: [item("u1", "userMessage", "SECRET-PROMPT"), item("a1")],
		});
		const server = [
			{ item: item("u1", "userMessage", "SECRET-PROMPT") },
			{ item: item("a1") },
		];
		const report = await checkChat(store, "c1", { items: async () => server });
		expect(report.ok).toBe(true);
		expect(storeCheck(store)).toMatchObject({
			parityOk: 1,
			parityMismatch: 0,
			parityUnchecked: 0,
		});
		store.close();
	});

	it("compares the computer-owned end time (the server keeps it)", () => {
		const store = ChatStore.open(dir, KEY);
		const started = {
			kind: "userMessage",
			id: "u1",
			text: "hi",
			timing: { startedAt: 1000 },
		} as unknown as SessionItem;
		store.receiveTurn({
			chatId: "c1",
			turnId: "t1",
			epoch: "e",
			fromId: "u1",
			items: [started],
			messages: [],
			messagesFrom: 0,
		});
		store.finalizeTurn({
			chatId: "c1",
			turnId: "t1",
			state: "completed",
			fromId: "u1",
			items: [
				{ ...started, timing: { startedAt: 1000, completedAt: 5000 } } as never,
			],
		});
		const served = (patch: object) => [
			{
				item: {
					...started,
					timing: { startedAt: 1000, completedAt: 5007 },
					...patch,
				},
			},
		];
		// The stored item keeps the computer's stamp.
		expect(
			(
				store.items("c1")[0]?.item as unknown as
					| { timing: { completedAt: number } }
					| undefined
			)?.timing.completedAt,
		).toBe(5000);
		// The server keeps the computer's stamp: the same value is the same item.
		const same = [
			{
				item: {
					...started,
					timing: { startedAt: 1000, completedAt: 5000 },
				},
			},
		];
		expect(compareChat(store, "c1", same).ok).toBe(true);
		// A server that stamped its own clock is drift now.
		expect(compareChat(store, "c1", served({})).ok).toBe(false);
		// A different message is still drift.
		expect(compareChat(store, "c1", served({ text: "other" })).ok).toBe(false);
		store.close();
	});

	it("canonical JSON ignores key order and undefined", () => {
		expect(
			canonicalJson({ b: 1, a: { d: [2, { y: 1, x: undefined }], c: null } }),
		).toBe(canonicalJson({ a: { c: null, d: [2, { y: 1 }] }, b: 1 }));
	});
});

describe("the key and the recovery key", () => {
	// A stand-in for safeStorage: sealed under a secret the test can change (a reset keychain).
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

	it("creates the key once, opens it from the keychain, and keeps asking until the recovery key is saved", async () => {
		const secret = crypto.randomBytes(32);
		expect((await loadKeyring(dir, keychain(secret))).status).toBe("new");
		const created = await createKeyring(dir, keychain(secret));
		expect(created.recoveryKeyText).toMatch(
			/^YTY1-[A-Z2-7]{4}(-[A-Z2-7]{1,4})+$/,
		);
		const opened = await loadKeyring(dir, keychain(secret));
		expect(opened).toMatchObject({ status: "ready", recoverySaved: false });
		if (opened.status === "ready")
			expect(opened.dataKey.equals(created.dataKey)).toBe(true);
		markRecoverySaved(dir);
		expect(await loadKeyring(dir, keychain(secret))).toMatchObject({
			recoverySaved: true,
		});
		// The recovery key is never written down.
		expect(fs.readFileSync(path.join(dir, "keys.json"), "utf8")).not.toContain(
			"YTY1",
		);
		// Windows has no POSIX permission bits.
		if (process.platform !== "win32")
			expect(fs.statSync(path.join(dir, "keys.json")).mode & 0o777).toBe(0o600);
	});

	it("a reset keychain locks the store; the recovery key opens it and re-wraps under the new keychain", async () => {
		const created = await createKeyring(dir, keychain(crypto.randomBytes(32)));
		const reset = keychain(crypto.randomBytes(32));
		expect((await loadKeyring(dir, reset)).status).toBe("locked");
		await expect(
			unlockWithRecoveryKey(dir, reset, "YTY1-AAAA-AAAA"),
		).rejects.toThrow();
		const wrong = formatRecoveryKey(crypto.randomBytes(32));
		await expect(unlockWithRecoveryKey(dir, reset, wrong)).rejects.toThrow(
			/not the one/,
		);
		// A one-character typo fails the checksum.
		const typo =
			created.recoveryKeyText.slice(0, 10) +
			(created.recoveryKeyText[10] === "A" ? "B" : "A") +
			created.recoveryKeyText.slice(11);
		await expect(unlockWithRecoveryKey(dir, reset, typo)).rejects.toThrow();
		const key = await unlockWithRecoveryKey(
			dir,
			reset,
			created.recoveryKeyText.toLowerCase(),
		);
		expect(key.equals(created.dataKey)).toBe(true);
		expect(await loadKeyring(dir, reset)).toMatchObject({
			status: "ready",
			recoverySaved: true,
		});
	});

	it("the recovery key text round-trips", () => {
		const key = crypto.randomBytes(32);
		expect(parseRecoveryKey(formatRecoveryKey(key)).equals(key)).toBe(true);
	});

	it("a keychain that cannot wrap still gives a recovery key", async () => {
		const broken: KeyWrap = {
			wrap: async () => {
				throw new Error("no keychain");
			},
			unwrap: async () => {
				throw new Error("no keychain");
			},
		};
		const created = await createKeyring(dir, broken);
		expect((await loadKeyring(dir, broken)).status).toBe("locked");
		const key = await unlockWithRecoveryKey(
			dir,
			broken,
			created.recoveryKeyText,
		);
		expect(key.equals(created.dataKey)).toBe(true);
	});
});

describe("the outgoing sends (outbox and queue)", () => {
	const entry = (turnId: string, text = "SECRET-OUTBOX-TEXT") => ({
		chatId: "c1",
		turnId,
		leaseId: "lease",
		messageId: `m-${turnId}`,
		startedAt: 1000,
		text,
		modelId: "local/anthropic/x",
	});

	it("keeps unregistered sends across a reopen, sealed, and forgets one when removed", () => {
		const store = ChatStore.open(dir, KEY);
		store.outboxPut(entry("t1"));
		store.outboxPut(entry("t2", "second"));
		store.outboxPut(entry("t1", "replaced"));
		store.close();
		const again = ChatStore.open(dir, KEY);
		expect(again.outboxList().map((e) => [e.turnId, e.text])).toEqual([
			["t1", "replaced"],
			["t2", "second"],
		]);
		again.outboxRemove("t1");
		expect(again.outboxList().map((e) => e.turnId)).toEqual(["t2"]);
		again.close();
		const bytes = fs
			.readFileSync(path.join(dir, "chats.db"))
			.toString("latin1");
		expect(bytes).not.toContain("SECRET-OUTBOX-TEXT");
	});

	const queued = (messageId: string, text = "later", chatId = "c1") => ({
		chatId,
		messageId,
		clientTurnId: `turn-${messageId}`,
		text,
		modelId: "local/anthropic/x",
		queuedAt: 5,
	});

	it("queues messages in order per chat, keeps them across a reopen, and never repeats a message id", () => {
		const store = ChatStore.open(dir, KEY);
		store.queuePut(queued("a", "SECRET-QUEUED"));
		store.queuePut(queued("b"));
		store.queuePut(queued("x", "other", "c2"));
		store.queuePut(queued("a", "SECRET-QUEUED"));
		store.close();
		const again = ChatStore.open(dir, KEY);
		expect(again.queueList("c1").map((e) => e.messageId)).toEqual(["a", "b"]);
		expect(again.queueChats().sort()).toEqual(["c1", "c2"]);
		again.queueRemove("a");
		expect(again.queueList("c1").map((e) => e.messageId)).toEqual(["b"]);
		again.close();
		const bytes = fs
			.readFileSync(path.join(dir, "chats.db"))
			.toString("latin1");
		expect(bytes).not.toContain("SECRET-QUEUED");
	});

	it("keeps attachment bytes sealed on disk and gives them back by hash", () => {
		const store = ChatStore.open(dir, KEY);
		const hash = store.putBlob(Buffer.from("ATTACHED-BYTES"), "text/plain");
		store.queuePut({
			...queued("a"),
			attachments: [
				{ id: "f1", name: "n.txt", mediaType: "text/plain", size: 14, hash },
			],
		});
		const [held] = store.queueList("c1");
		expect(held?.attachments?.[0]?.hash).toBe(hash);
		expect(store.blob(hash)?.toString()).toBe("ATTACHED-BYTES");
		store.close();
	});
});

describe("replaceItem", () => {
	// A background command's card is closed between turns (local-background-wake.ts):
	// one item rewritten in place, the rest untouched, and the change is a new revision.
	it("rewrites one item in place and bumps the chat's revision", () => {
		const store = ChatStore.open(dir, KEY);
		seed(store);
		store.finalizeTurn({
			chatId: "c1",
			turnId: "t1",
			state: "completed",
			fromId: "u1",
			items: [
				item("u1", "userMessage", "SECRET-PROMPT"),
				tool("call1", "running"),
				item("a1"),
			],
		});
		const before = store.chatInfo("c1")?.itemsRev ?? 0;
		expect(store.replaceItem("c1", tool("call1", "completed"))).toBe(true);
		expect(store.items("c1").map(({ item: saved }) => saved)).toEqual([
			item("u1", "userMessage", "SECRET-PROMPT"),
			tool("call1", "completed"),
			item("a1"),
		]);
		expect(store.chatInfo("c1")?.itemsRev).toBeGreaterThan(before);
		expect(store.replaceItem("c1", tool("missing", "completed"))).toBe(false);
		store.close();
	});
});
