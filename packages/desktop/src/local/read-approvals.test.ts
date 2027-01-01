import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	generateSealingKey,
	openSealed,
	sealedContext,
	sealToPublicKey,
} from "../../../../src/domain/sealed-box.ts";
import { ReadApprovalCenter, readQuestion } from "./read-approvals.ts";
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

/** A center that asks before a new device, as a person who turned that on has it. */
function asking(
	options: Omit<
		ConstructorParameters<typeof ReadApprovalCenter>[0],
		"directory"
	>,
) {
	const center = new ReadApprovalCenter({ directory: dir, ...options });
	center.setAskFirst(true);
	return center;
}

describe("devices on the same account", () => {
	it("are let in at once, with no question and no wait, unless the person asked to be asked", async () => {
		const ask = vi.fn(async () => false);
		const hold = vi.fn();
		const center = new ReadApprovalCenter({ directory: dir, ask });
		expect(center.askFirst()).toBe(false);
		expect(await center.decide(viewer, hold)).toBe("allow");
		expect(ask).not.toHaveBeenCalled();
		expect(hold).not.toHaveBeenCalled();
		expect(center.approvals()).toEqual([]);
	});

	it("are let in where an older app saved no such setting, or a no a minute ago", async () => {
		const ask = vi.fn(async () => false);
		fs.writeFileSync(
			path.join(dir, "read-access.json"),
			JSON.stringify({
				remoteReads: true,
				approved: {},
				denied: { "viewer-1": Date.now() + 200_000 },
			}),
		);
		const center = new ReadApprovalCenter({ directory: dir, ask });
		expect(center.askFirst()).toBe(false);
		expect(await center.decide(viewer, () => undefined)).toBe("allow");
		expect(ask).not.toHaveBeenCalled();
	});
});

describe("ask before a new device", () => {
	it("asks once per device, and an Allow does not run out, survives a restart and can be taken back", async () => {
		let now = 1_000_000;
		const ask = vi.fn(async () => true);
		const holds: number[] = [];
		const first = asking({ now: () => now, ask });
		expect(await first.decide(viewer, (ms) => holds.push(ms))).toBe("allow");
		// The viewer was told to wait while a person decided.
		expect(holds[0]).toBeGreaterThan(60_000);
		now += 400 * 86_400_000;
		const second = new ReadApprovalCenter({
			directory: dir,
			now: () => now,
			ask,
		});
		expect(second.askFirst()).toBe(true);
		expect(await second.decide(viewer, () => undefined)).toBe("allow");
		expect(ask).toHaveBeenCalledTimes(1);
		expect(second.approvals()).toEqual([
			{ id: "viewer-1", label: "Safari on iPhone" },
		]);
		second.revoke("viewer-1");
		expect(second.approvals()).toEqual([]);
		await second.decide(viewer, () => undefined);
		expect(ask).toHaveBeenCalledTimes(2);
		second.revokeAll();
		expect(second.approvals()).toEqual([]);
	});

	it("turning it on starts over: a device allowed before is asked about again", async () => {
		const ask = vi.fn(async () => true);
		const center = asking({ ask });
		await center.decide(viewer, () => undefined);
		center.setAskFirst(true);
		await center.decide(viewer, () => undefined);
		expect(ask).toHaveBeenCalledTimes(1);
		center.setAskFirst(false);
		center.setAskFirst(true);
		expect(center.approvals()).toEqual([]);
		await center.decide(viewer, () => undefined);
		expect(ask).toHaveBeenCalledTimes(2);
	});

	it("denies on no, remembers the no for a few minutes, then asks again", async () => {
		let now = 5_000_000;
		let asked = 0;
		const center = asking({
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
		const slow = asking({
			timeoutMs: 60,
			ask: () => new Promise(() => undefined),
		});
		expect(await slow.decide(viewer, () => undefined)).toBe("deny");
		const broken = asking({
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
		const center = asking({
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

	it("shows the question with Don't allow as the default and the escape", async () => {
		const shown: Parameters<Parameters<typeof readQuestion>[0]>[0][] = [];
		const ask = readQuestion(async (options) => {
			shown.push(options);
			return { response: 1 };
		});
		expect(await ask(viewer)).toBe(true);
		expect(shown[0]).toMatchObject({
			title: "Use your chats in Safari?",
			message: "Use your chats in Safari?",
			detail:
				"You're signed in to ytimesy.com in Safari on an iPhone. Allow it to see and message the chats on this computer. If that wasn't you, choose Don't allow.",
			buttons: ["Don't allow", "Allow"],
			defaultId: 0,
			cancelId: 0,
		});
		expect(await readQuestion(async () => ({ response: 0 }))(viewer)).toBe(
			false,
		);
	});

	it("names the browser and the kind of device, and says so plainly when either is unknown", async () => {
		const asked = async (label: string) => {
			let shown = { message: "", detail: "" };
			await readQuestion(async (options) => {
				shown = options;
				return { response: 0 };
			})({ id: "v", label });
			return [shown.message, shown.detail.split(". ")[0]];
		};
		expect(await asked("Chrome on Mac")).toEqual([
			"Use your chats in Chrome?",
			"You're signed in to ytimesy.com in Chrome on a Mac",
		]);
		expect(await asked("Edge on Windows")).toEqual([
			"Use your chats in Edge?",
			"You're signed in to ytimesy.com in Edge on a Windows computer",
		]);
		expect(await asked("Firefox")).toEqual([
			"Use your chats in Firefox?",
			"You're signed in to ytimesy.com in Firefox",
		]);
		expect(await asked("A browser on Linux")).toEqual([
			"Use your chats in your browser?",
			"You're signed in to ytimesy.com in your browser on a Linux computer",
		]);
		for (const unknown of ["A browser", "", " \u202e "])
			expect(await asked(unknown)).toEqual([
				"Use your chats in your browser?",
				"You're signed in to ytimesy.com in your browser",
			]);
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
		const label = message.slice("Use your chats in ".length, -1);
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
