import { describe, expect, it } from "vitest";
import type { ModsSnapshot } from "../../../../src/domain/mods-bridge.ts";
import type {
	CustomizeReview,
	SelfCheckResult,
} from "../../../../src/domain/mods-self-check.ts";
import {
	createCustomizeGuard,
	type SelfCheckPage,
} from "./self-check-guard.ts";

const PASS: SelfCheckResult = {
	ok: true,
	problems: [],
	looked: { controls: 5, texts: 40 },
};
const FAIL: SelfCheckResult = {
	ok: false,
	problems: [
		{
			kind: "control",
			key: "control:send:hidden",
			detail: "the Send/Stop button is hidden.",
		},
	],
	looked: { controls: 5, texts: 40 },
};
const GOOD: ModsSnapshot = {
	folder: "/mods",
	safeMode: { on: false, reason: null },
	styles: [],
};

function setup(results: SelfCheckResult[]) {
	const calls: string[] = [];
	const reviews: CustomizeReview[] = [];
	let dirty = true;
	let status = "M styles/a.css";
	let pictures = 0;
	const page: SelfCheckPage = {
		begin: async () => {
			calls.push("begin");
		},
		check: async (before) => {
			calls.push(`check:${before.folder}`);
			return results.shift() ?? PASS;
		},
		capture: async () => `picture-${++pictures}`,
		show: async (screen) => {
			calls.push(`show:${screen}`);
			return async () => {
				calls.push(`restore:${screen}`);
			};
		},
		preview: async (before) => {
			calls.push(before ? "preview:before" : "preview:now");
		},
	};
	const guard = createCustomizeGuard({
		page: () => page,
		dirty: async () => dirty,
		status: async () => status,
		lastGood: async () => GOOD,
		revert: async () => {
			calls.push("revert");
			dirty = false;
		},
		review: (review) => reviews.push(review),
	});
	return {
		guard,
		calls,
		reviews,
		setDirty: (next: boolean) => {
			dirty = next;
		},
		setStatus: (next: string) => {
			status = next;
		},
	};
}

describe("the Customize guard", () => {
	it("checks the page after a write; a pass says nothing, so the agent goes on undisturbed", async () => {
		const { guard, calls } = setup([PASS]);
		await guard.start("t1");
		expect(await guard.afterTool("t1", "write")).toBeNull();
		expect(calls).toEqual(["begin", "check:/mods"]);
	});

	it("does not check after a read, nor again when nothing changed since", async () => {
		const { guard, calls } = setup([PASS, PASS]);
		expect(await guard.afterTool("t1", "read")).toBeNull();
		await guard.afterTool("t1", "edit");
		expect(await guard.afterTool("t1", "bash")).toBeNull();
		expect(await guard.afterTool("t1", "app_customize")).toBeNull();
		expect(calls.filter((call) => call.startsWith("check"))).toHaveLength(1);
	});

	it("checks a change made with app_customize, from any chat", async () => {
		const { guard, calls } = setup([FAIL]);
		const note = await guard.afterTool("t1", "app_customize");
		expect(note).toContain("Self-check failed");
		expect(calls.filter((call) => call.startsWith("check"))).toHaveLength(1);
	});

	it("gives the failures back after a change, as a result the agent must address", async () => {
		const { guard } = setup([FAIL]);
		const note = await guard.afterTool("t1", "write");
		expect(note).toContain("Self-check failed");
		expect(note).toContain("- [control] the Send/Stop button is hidden.");
	});

	it("a passing finish shows the person before and after, and lets the turn end", async () => {
		const { guard, reviews } = setup([PASS]);
		await guard.start("t1");
		expect(await guard.beforeFinish("t1")).toBeNull();
		expect(reviews).toEqual([
			{
				turnId: "t1",
				outcome: "kept",
				before: "picture-1",
				after: "picture-2",
				problems: [],
				attempts: 0,
			},
		]);
	});

	it("a failing finish sends the agent back; fixed on the second try, it ends kept", async () => {
		const { guard, reviews } = setup([FAIL, PASS]);
		await guard.start("t1");
		const first = await guard.beforeFinish("t1");
		expect(first).toContain("attempt 1 of 3");
		expect(reviews).toEqual([]);
		expect(await guard.beforeFinish("t1")).toBeNull();
		expect(reviews.map((review) => [review.outcome, review.attempts])).toEqual([
			["kept", 1],
		]);
	});

	it("after three failed finishes the change goes back by itself and the person is told why", async () => {
		const { guard, calls, reviews } = setup([FAIL, FAIL, FAIL]);
		await guard.start("t1");
		expect(await guard.beforeFinish("t1")).toContain("attempt 1 of 3");
		expect(await guard.beforeFinish("t1")).toContain("attempt 2 of 3");
		expect(await guard.beforeFinish("t1")).toBeNull();
		expect(calls).toContain("revert");
		expect(reviews).toEqual([
			expect.objectContaining({
				outcome: "reverted",
				problems: ["the Send/Stop button is hidden."],
			}),
		]);
		// Settled: a later finish of the same turn does nothing more.
		expect(await guard.beforeFinish("t1")).toBeNull();
		expect(reviews).toHaveLength(1);
	});

	it("a turn that changed nothing finishes with no check and no pictures", async () => {
		const { guard, calls, reviews, setDirty } = setup([FAIL]);
		setDirty(false);
		expect(await guard.beforeFinish("t1")).toBeNull();
		expect(calls).toEqual([]);
		expect(reviews).toEqual([]);
	});

	it("look shows each screen with and without the change, then puts the screen back", async () => {
		const { guard, calls } = setup([PASS]);
		const result = await guard.look(["sidebar"]);
		expect(result.images.map((image) => image.label)).toEqual([
			"sidebar, with your change",
			"sidebar, without your change",
		]);
		expect(calls).toEqual([
			"show:sidebar",
			"preview:before",
			"preview:now",
			"restore:sidebar",
			"check:/mods",
		]);
		expect(result.text).toContain("Self-check passed");
	});

	it("look with nothing pending shows the current version only", async () => {
		const { guard, setDirty } = setup([]);
		setDirty(false);
		const result = await guard.look([]);
		expect(result.images.map((image) => image.label)).toEqual([
			"chat, with your change",
		]);
		expect(result.text).toContain("No unsaved change");
	});
});
