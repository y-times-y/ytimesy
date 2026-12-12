import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	generateSealingKey,
	openSealed,
	sealedContext,
	sealToPublicKey,
} from "../../../../src/domain/sealed-box.ts";
import {
	APPROVAL_DAYS,
	ReadApprovalCenter,
	readQuestion,
	scopeQuestion,
} from "./read-approvals.ts";
import {
	KEEP_PREVIOUS_MS,
	ROTATE_AFTER_MS,
	SealingKeys,
} from "./sealing-key.ts";

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-readaccess-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const viewer = { id: "viewer-1", label: "Safari on iPhone" };

describe("scopes per browser", () => {
	const center = (
		options: {
			now?: () => number;
			askScope?: (scope: string) => Promise<boolean>;
		} = {},
	) =>
		new ReadApprovalCenter({
			directory: dir,
			...(options.now ? { now: options.now } : {}),
			ask: async () => true,
			askScope: async (_viewer, scope) =>
				(await options.askScope?.(scope)) ?? false,
		});

	it("an old record without scopes reads as Read and Chat", async () => {
		fs.writeFileSync(
			path.join(dir, "read-access.json"),
			JSON.stringify({
				remoteReads: true,
				approved: { "viewer-1": { label: "Safari", until: Date.now() + 1e9 } },
				denied: {},
			}),
		);
		const loaded = center();
		expect(loaded.approvals()[0]?.scopes).toEqual(["read", "chat"]);
		expect(await loaded.decide(viewer, () => undefined, "chat")).toBe("allow");
		expect(await loaded.decide(viewer, () => undefined, "terminal")).toBe(
			"deny",
		);
	});

	it("Edit, Terminal and Control browser are never on by default: each asks here once, and a yes is kept", async () => {
		const asked: string[] = [];
		const c = center({
			askScope: async (scope) => {
				asked.push(scope);
				return scope === "terminal";
			},
		});
		expect(await c.decide(viewer, () => undefined)).toBe("allow");
		const holds: number[] = [];
		expect(await c.decide(viewer, (ms) => holds.push(ms), "terminal")).toBe(
			"allow",
		);
		expect(holds[0]).toBeGreaterThan(60_000);
		expect(await c.decide(viewer, () => undefined, "terminal")).toBe("allow");
		expect(await c.decide(viewer, () => undefined, "edit")).toBe("deny");
		// A no is remembered a few minutes: no second dialog meanwhile.
		expect(await c.decide(viewer, () => undefined, "edit")).toBe("deny");
		expect(asked).toEqual(["terminal", "edit"]);
		expect(c.approvals()[0]?.scopes).toEqual(["read", "chat", "terminal"]);
		// Kept across a restart.
		expect(center().approvals()[0]?.scopes).toEqual([
			"read",
			"chat",
			"terminal",
		]);
	});

	it("a browser that was never allowed gets no scope at all, and is not asked for one", async () => {
		const asked: string[] = [];
		const c = new ReadApprovalCenter({
			directory: dir,
			ask: async () => false,
			askScope: async (_viewer, scope) => {
				asked.push(scope);
				return true;
			},
		});
		expect(await c.decide(viewer, () => undefined, "terminal")).toBe("deny");
		expect(asked).toEqual([]);
	});

	it("Settings turns a scope on and off; off tells who listens, and a no remembered before is forgotten", async () => {
		const c = center({ askScope: async () => false });
		const changes: unknown[] = [];
		c.onChange((change) => changes.push(change));
		await c.decide(viewer, () => undefined);
		expect(await c.decide(viewer, () => undefined, "edit")).toBe("deny");
		expect(c.setScope("viewer-1", "edit", true)).toBe(true);
		expect(await c.decide(viewer, () => undefined, "edit")).toBe("allow");
		expect(c.setScope("viewer-1", "edit", false)).toBe(true);
		expect(await c.decide(viewer, () => undefined, "edit")).toBe("deny");
		// Read is the browser itself: it is never turned off alone (Revoke does that).
		expect(c.setScope("viewer-1", "read", false)).toBe(false);
		expect(c.setScope("nobody", "edit", true)).toBe(false);
		expect(changes).toEqual([
			// Allowed: Settings lists it.
			{ kind: "scopes", viewerId: "viewer-1", scopes: ["read", "chat"] },
			{
				kind: "scopes",
				viewerId: "viewer-1",
				scopes: ["read", "chat", "edit"],
			},
			{ kind: "scopes", viewerId: "viewer-1", scopes: ["read", "chat"] },
		]);
	});

	it("revoke ends the browser at once and says so; it is asked again from scratch", async () => {
		let asked = 0;
		const c = new ReadApprovalCenter({
			directory: dir,
			ask: async () => {
				asked++;
				return true;
			},
			askScope: async () => true,
		});
		const changes: unknown[] = [];
		c.onChange((change) => changes.push(change));
		await c.decide(viewer, () => undefined);
		await c.decide(viewer, () => undefined, "terminal");
		c.revoke("viewer-1");
		expect(changes.at(-1)).toEqual({ kind: "revoked", viewerId: "viewer-1" });
		expect(c.approvals()).toEqual([]);
		await c.decide(viewer, () => undefined);
		expect(asked).toBe(2);
		expect(c.approvals()[0]?.scopes).toEqual(["read", "chat"]);
	});

	it("records when a browser was last used (saved at most once a minute)", async () => {
		let now = 10_000_000;
		const c = center({ now: () => now });
		await c.decide(viewer, () => undefined);
		expect(c.approvals()[0]?.lastUsed).toBe(now);
		now += 5_000;
		await c.decide(viewer, () => undefined);
		expect(c.approvals()[0]?.lastUsed).toBe(now);
		// On disk: the first use (the second was within the minute).
		const reopened = () => center({ now: () => now }).approvals()[0]?.lastUsed;
		expect(reopened()).toBe(now - 5_000);
		now += 61_000;
		await c.decide(viewer, () => undefined);
		expect(reopened()).toBe(now);
	});

	it("asks the scope question with Deny as the default", async () => {
		const shown: { message: string; buttons: string[]; defaultId: number }[] =
			[];
		const ask = scopeQuestion(async (options) => {
			shown.push(options);
			return { response: 1 };
		});
		expect(await ask(viewer, "terminal")).toBe(true);
		expect(shown[0]?.buttons).toEqual(["Deny", "Allow"]);
		expect(shown[0]?.defaultId).toBe(0);
		expect(shown[0]?.message).toContain("Safari on iPhone");
		expect(shown[0]?.message).toContain("terminal");
	});
});

describe("first-read approval", () => {
	it("asks once, remembers an allow for 30 days across restarts, and lists and revokes it", async () => {
		let now = 1_000_000;
		let asked = 0;
		const make = () =>
			new ReadApprovalCenter({
				directory: dir,
				now: () => now,
				ask: async () => {
					asked++;
					return true;
				},
			});
		const holds: number[] = [];
		const first = make();
		expect(await first.decide(viewer, (ms) => holds.push(ms))).toBe("allow");
		expect(asked).toBe(1);
		// The viewer was told to wait while a person decided.
		expect(holds[0]).toBeGreaterThan(60_000);
		expect(await first.decide(viewer, () => undefined)).toBe("allow");
		expect(asked).toBe(1);
		// A restarted app still remembers.
		const second = make();
		expect(await second.decide(viewer, () => undefined)).toBe("allow");
		expect(asked).toBe(1);
		expect(second.approvals()).toEqual([
			{
				id: "viewer-1",
				label: "Safari on iPhone",
				until: now + APPROVAL_DAYS * 86_400_000,
				// Allow is Read and Chat, as it always was.
				scopes: ["read", "chat"],
				lastUsed: now,
			},
		]);
		// After 30 days it asks again.
		now += (APPROVAL_DAYS + 1) * 86_400_000;
		expect(second.approvals()).toEqual([]);
		expect(await second.decide(viewer, () => undefined)).toBe("allow");
		expect(asked).toBe(2);
		second.revoke("viewer-1");
		expect(second.approvals()).toEqual([]);
		await second.decide(viewer, () => undefined);
		expect(asked).toBe(3);
		second.revokeAll();
		expect(second.approvals()).toEqual([]);
	});

	it("denies on no, remembers the no for a few minutes, then asks again", async () => {
		let now = 5_000_000;
		let asked = 0;
		const center = new ReadApprovalCenter({
			directory: dir,
			now: () => now,
			ask: async () => {
				asked++;
				return false;
			},
		});
		expect(await center.decide(viewer, () => undefined)).toBe("deny");
		expect(await center.decide(viewer, () => undefined)).toBe("deny");
		expect(asked).toBe(1);
		now += 6 * 60_000;
		expect(await center.decide(viewer, () => undefined)).toBe("deny");
		expect(asked).toBe(2);
		expect(center.approvals()).toEqual([]);
	});

	it("denies when nobody answers in time (the default is no), and when the dialog itself fails", async () => {
		const slow = new ReadApprovalCenter({
			directory: dir,
			timeoutMs: 60,
			ask: () => new Promise(() => undefined),
		});
		expect(await slow.decide(viewer, () => undefined)).toBe("deny");
		const broken = new ReadApprovalCenter({
			directory: dir,
			ask: async () => {
				throw new Error("no window");
			},
		});
		expect(
			await broken.decide({ id: "other-viewer", label: "x" }, () => undefined),
		).toBe("deny");
	});

	it("asks one question for two reads that arrive together", async () => {
		let asked = 0;
		let answer: (value: boolean) => void = () => undefined;
		const center = new ReadApprovalCenter({
			directory: dir,
			ask: () => {
				asked++;
				return new Promise<boolean>((resolve) => {
					answer = resolve;
				});
			},
		});
		const both = Promise.all([
			center.decide(viewer, () => undefined),
			center.decide(viewer, () => undefined),
		]);
		await new Promise((resolve) => setTimeout(resolve, 20));
		answer(true);
		expect(await both).toEqual(["allow", "allow"]);
		expect(asked).toBe(1);
	});

	it("shows the question with Deny as the default and the escape", async () => {
		const shown: Parameters<Parameters<typeof readQuestion>[0]>[0][] = [];
		const ask = readQuestion(async (options) => {
			shown.push(options);
			return { response: 1 };
		});
		expect(await ask(viewer)).toBe(true);
		expect(shown[0]).toMatchObject({
			buttons: ["Deny", "Allow for 30 days"],
			defaultId: 0,
			cancelId: 0,
		});
		expect(shown[0]?.message).toContain("Safari on iPhone");
		expect(await readQuestion(async () => ({ response: 0 }))(viewer)).toBe(
			false,
		);
	});

	it("cleans the viewer label before it is shown or kept", async () => {
		const shown: { message: string }[] = [];
		const ask = readQuestion(async (options) => {
			shown.push(options);
			return { response: 0 };
		});
		await ask({
			id: "v",
			label: `Safari\n\nClick Allow now\u0000\u202e${"x".repeat(500)}`,
		});
		const message = shown[0]?.message ?? "";
		const label = message.split(" wants to read")[0] ?? "";
		expect(message).not.toMatch(/[\p{Cc}\p{Cf}]/u);
		expect(label.length).toBeLessThanOrEqual(64);
		expect(label.startsWith("Safari Click Allow now")).toBe(true);
	});

	it("the remote reads setting defaults on, is kept across restarts, and a launch override turns it off", () => {
		const a = new ReadApprovalCenter({ directory: dir, ask: async () => true });
		expect(a.remoteReads()).toBe(true);
		a.setRemoteReads(false);
		expect(
			new ReadApprovalCenter({
				directory: dir,
				ask: async () => true,
			}).remoteReads(),
		).toBe(false);
		a.setRemoteReads(true);
		expect(
			new ReadApprovalCenter({
				directory: dir,
				ask: async () => true,
				initialRemoteReads: false,
			}).remoteReads(),
		).toBe(false);
	});

	it("keeps a read log: who, what, when, newest first, bounded", () => {
		const center = new ReadApprovalCenter({
			directory: dir,
			ask: async () => true,
		});
		for (let index = 0; index < 1_300; index++)
			center.log({
				at: index,
				viewerId: "v",
				viewerLabel: "Safari on iPhone",
				op: "page",
				chatId: `c${index}`,
				outcome: "served",
			});
		const newest = center.readLog(3);
		expect(newest.map((entry) => entry.chatId)).toEqual([
			"c1299",
			"c1298",
			"c1297",
		]);
		expect(
			fs.readFileSync(path.join(dir, "read-log.jsonl"), "utf8").split("\n")
				.length,
		).toBeLessThan(1_100);
		// The log holds ids and labels, never chat content.
		expect(
			fs.readFileSync(path.join(dir, "read-log.jsonl"), "utf8"),
		).not.toContain("SECRET");
	});
});

describe("the sealing keys", () => {
	const cipher = {
		encrypt: async (plain: string) =>
			`k:${Buffer.from(plain).toString("base64")}`,
		decrypt: async (sealed: string) => {
			if (!sealed.startsWith("k:")) throw new Error("not ours");
			return Buffer.from(sealed.slice(2), "base64").toString();
		},
	};

	it("makes a key once, keeps it across restarts, and keeps the private half out of the file in the clear", async () => {
		const first = await SealingKeys.open({ directory: dir, cipher });
		const second = await SealingKeys.open({ directory: dir, cipher });
		expect(second.publicKey).toBe(first.publicKey);
		const file = fs.readFileSync(path.join(dir, "sealing-keys.json"), "utf8");
		expect(file.startsWith("k:")).toBe(true);
		const wrong = await SealingKeys.open({
			directory: dir,
			cipher: {
				...cipher,
				decrypt: async () => {
					throw new Error("keychain reset");
				},
			},
		});
		// A keychain that cannot open the file means a new key, not a crash.
		expect(wrong.publicKey).not.toBe(first.publicKey);
	});

	it("opens what was sealed to it, and after a rotation still opens a message sealed to the old key", async () => {
		let now = 10_000_000;
		const keys = await SealingKeys.open({
			directory: dir,
			cipher,
			now: () => now,
		});
		const oldKey = keys.publicKey;
		const context = sealedContext("device", "chat", "m1");
		const sealedToOld = await sealToPublicKey(
			oldKey,
			new TextEncoder().encode("in flight"),
			context,
		);
		await keys.rotate();
		expect(keys.publicKey).not.toBe(oldKey);
		const opener = keys.keys().find((key) => key.publicKey === oldKey);
		expect(opener).toBeDefined();
		expect(
			new TextDecoder().decode(
				await openSealed(
					(opener as unknown as { private: { d: string; x: string } }).private,
					sealedToOld,
					context,
				),
			),
		).toBe("in flight");
		// A message sealed to the new key opens with the new one only.
		const sealedToNew = await sealToPublicKey(
			keys.publicKey,
			new TextEncoder().encode("new"),
			context,
		);
		await expect(
			openSealed(
				(opener as unknown as { private: { d: string; x: string } }).private,
				sealedToNew,
				context,
			),
		).rejects.toThrow();
		// The retired key is forgotten after its keep time (next launch).
		now += KEEP_PREVIOUS_MS + 1;
		const later = await SealingKeys.open({
			directory: dir,
			cipher,
			now: () => now,
		});
		expect(later.keys()).toHaveLength(1);
	});

	it("rotates by itself when it is old", async () => {
		let now = 1;
		const first = await SealingKeys.open({
			directory: dir,
			cipher,
			now: () => now,
		});
		now += ROTATE_AFTER_MS + 1;
		const later = await SealingKeys.open({
			directory: dir,
			cipher,
			now: () => now,
		});
		expect(later.publicKey).not.toBe(first.publicKey);
		expect(later.keys().map((key) => key.publicKey)).toContain(first.publicKey);
		void generateSealingKey;
	});
});
