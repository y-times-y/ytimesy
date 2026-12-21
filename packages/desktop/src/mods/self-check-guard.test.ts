import { describe, expect, it } from "vitest";
import type { ModsSnapshot } from "../../../../src/domain/mods-bridge.ts";
import type {
	CustomizeReview,
	SelfCheckResult,
} from "../../../../src/domain/mods-self-check.ts";
import {
	type ChangeSize,
	createCustomizeGuard,
	isBigChange,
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

const SMALL: ChangeSize = { files: 1, lines: 3, newMod: false, themeVars: 0 };
const THEME: ChangeSize = { files: 1, lines: 40, newMod: false, themeVars: 12 };

function setup(
	results: SelfCheckResult[],
	options: { size?: ChangeSize; critique?: boolean } = {},
) {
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
		size: async () => options.size ?? THEME,
		critique: () => options.critique ?? true,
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

/** The agent looks at its change (the `look` tool), as the guard now requires before a finish. */
const looked = (guard: ReturnType<typeof setup>["guard"]) =>
	guard.look(["chat"]);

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

	it("a second app_customize write after a look needs a new look, and counts toward the critique", async () => {
		const { guard, setStatus } = setup([PASS, PASS, PASS, PASS]);
		await guard.start("t1");
		await guard.afterTool("t1", "app_customize");
		await looked(guard);
		// Critique asked once after the look.
		expect(await guard.beforeFinish("t1")).toContain(
			"three concrete visual flaws",
		);
		await looked(guard);
		// The same file written again: the folder's fingerprint moves (content), the status line does not.
		setStatus("M styles/a.css #2");
		await guard.afterTool("t1", "app_customize");
		expect(await guard.beforeFinish("t1")).toContain("look again");
		await looked(guard);
		expect(await guard.beforeFinish("t1")).toContain(
			"three concrete visual flaws",
		);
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

	it("a passing finish after a look and a critique round shows the person before and after", async () => {
		const { guard, reviews } = setup([]);
		await guard.start("t1");
		await looked(guard);
		expect(await guard.beforeFinish("t1")).toContain("three");
		await looked(guard);
		expect(await guard.beforeFinish("t1")).toBeNull();
		expect(reviews).toEqual([
			expect.objectContaining({
				turnId: "t1",
				outcome: "kept",
				before: "picture-1",
				problems: [],
				attempts: 0,
			}),
		]);
	});

	it("a failing finish sends the agent back; fixed on the second try, it ends kept", async () => {
		const { guard, reviews } = setup([FAIL, PASS]);
		await guard.start("t1");
		const first = await guard.beforeFinish("t1");
		expect(first).toContain("attempt 1 of 3");
		expect(reviews).toEqual([]);
		await looked(guard);
		await guard.beforeFinish("t1"); // the critique request
		await looked(guard);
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

	it("refuses a finish with a change nobody looked at, and says to call look and compare with the request", async () => {
		const { guard, reviews } = setup([]);
		await guard.start("t1");
		const note = await guard.beforeFinish("t1");
		expect(note).toContain("look");
		expect(note).toContain("request");
		expect(reviews).toEqual([]);
	});

	it("an edit after the last look needs another look", async () => {
		const { guard, setStatus } = setup([]);
		await guard.start("t1");
		await looked(guard);
		setStatus("M styles/b.css");
		await guard.afterTool("t1", "edit");
		expect(await guard.beforeFinish("t1")).toContain("look");
	});

	it("a read-only tool call after the look does not ask for another look", async () => {
		const { guard } = setup([]);
		await guard.start("t1");
		await looked(guard);
		await guard.afterTool("t1", "bash");
		await guard.afterTool("t1", "read");
		expect(await guard.beforeFinish("t1")).toContain("three");
	});

	it("the first finish after a look asks for a critique: three concrete flaws, fix them, look again", async () => {
		const { guard } = setup([]);
		await guard.start("t1");
		await looked(guard);
		const note = await guard.beforeFinish("t1");
		expect(note).toContain("three");
		for (const word of ["spacing", "hierarchy", "contrast", "alignment"])
			expect(note).toContain(word);
		expect(note).toContain("look");
	});

	it("a small tweak finishes after its look, with no critique", async () => {
		const { guard, reviews } = setup([], { size: SMALL });
		await guard.start("t1");
		await looked(guard);
		expect(await guard.beforeFinish("t1")).toBeNull();
		expect(reviews).toHaveLength(1);
		expect(guard.stats().critiqueRounds).toBe(0);
	});

	it("with the setting off, even a theme finishes after its look; the look stays required", async () => {
		const { guard, reviews } = setup([], { critique: false });
		await guard.start("t1");
		expect(await guard.beforeFinish("t1")).toContain("look");
		await looked(guard);
		expect(await guard.beforeFinish("t1")).toBeNull();
		expect(reviews).toHaveLength(1);
		expect(guard.stats().critiqueRounds).toBe(0);
	});

	it("sizes a change from the folder: a theme, a new mod, 3 files or more than 60 lines are big; a tweak is not", () => {
		expect(isBigChange(SMALL)).toBe(false);
		expect(isBigChange({ ...SMALL, lines: 60 })).toBe(false);
		expect(isBigChange({ ...SMALL, lines: 61 })).toBe(true);
		expect(isBigChange({ ...SMALL, files: 3 })).toBe(true);
		expect(isBigChange({ ...SMALL, newMod: true })).toBe(true);
		expect(isBigChange({ ...SMALL, themeVars: 8 })).toBe(true);
		expect(isBigChange({ ...SMALL, themeVars: 7 })).toBe(false);
	});

	it("a second critique round only follows fixes from the first", async () => {
		const { guard, setStatus } = setup([]);
		await guard.start("t1");
		await looked(guard);
		expect(await guard.beforeFinish("t1")).toContain("three");
		setStatus("M styles/fix.css");
		await guard.afterTool("t1", "edit");
		await looked(guard);
		expect(await guard.beforeFinish("t1")).toContain("three");
		await looked(guard);
		expect(await guard.beforeFinish("t1")).toBeNull();
	});

	it("a model with nothing to fix finishes after its second look", async () => {
		const { guard, reviews } = setup([]);
		await guard.start("t1");
		await looked(guard);
		await guard.beforeFinish("t1");
		// It must look again, even with no edit.
		expect(await guard.beforeFinish("t1")).toContain("look");
		await looked(guard);
		expect(await guard.beforeFinish("t1")).toBeNull();
		expect(reviews).toHaveLength(1);
	});

	it("at most two critique rounds, then the turn finishes", async () => {
		const { guard, setStatus, reviews } = setup([]);
		await guard.start("t1");
		let notes = 0;
		for (let round = 0; round < 6; round++) {
			setStatus(`M styles/round-${round}.css`);
			await guard.afterTool("t1", "edit");
			await looked(guard);
			const note = await guard.beforeFinish("t1");
			if (note === null) break;
			notes++;
		}
		expect(notes).toBe(2);
		expect(reviews).toHaveLength(1);
		expect(reviews[0]?.outcome).toBe("kept");
	});

	it("a model that never looks is let go after three refusals, so a turn stays bounded", async () => {
		const { guard, reviews } = setup([]);
		await guard.start("t1");
		for (let n = 0; n < 3; n++)
			expect(await guard.beforeFinish("t1")).toContain("look");
		expect(await guard.beforeFinish("t1")).toBeNull();
		expect(reviews).toHaveLength(1);
	});

	it("counts per turn whether look ran and how many times, without any content", async () => {
		const { guard } = setup([]);
		await guard.start("t1");
		await looked(guard);
		await guard.beforeFinish("t1");
		await looked(guard);
		await guard.beforeFinish("t1");
		await guard.start("t2");
		for (let n = 0; n < 4; n++) await guard.beforeFinish("t2");
		expect(guard.stats()).toEqual({
			changedTurns: 2,
			turnsWithLook: 1,
			looks: 2,
			refusals: 3,
			critiqueRounds: 1,
		});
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
