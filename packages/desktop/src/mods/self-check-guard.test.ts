import { describe, expect, it } from "vitest";
import type { ModsSnapshot } from "../../../../src/domain/mods-bridge.ts";
import type {
	CustomizeReview,
	InspectInput,
	InspectReport,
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
const SOFT: SelfCheckResult = {
	ok: false,
	problems: [
		{
			kind: "contrast",
			key: "contrast:sidebar a",
			detail: 'sidebar a "Chats" reads at 1.2:1 (needs 4.5:1).',
		},
	],
	looked: { controls: 5, texts: 40 },
};
const HARD: SelfCheckResult = {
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
const REPORT: InspectReport = {
	kind: "point",
	query: "(40, 300) in a 1200x800 window",
	scene: true,
	elements: [
		{
			tag: "nav",
			id: "",
			classes: ["sidebar-nav"],
			data: {},
			role: "",
			box: { x: 0, y: 200, w: 240, h: 300 },
			backgroundColor: "rgba(0, 0, 0, 0)",
			backgroundImage: "none",
			color: "rgb(171, 171, 171)",
			opacity: "1",
			zIndex: "auto",
			position: "static",
			token: "",
			opaque: false,
			paint: "nothing (see-through)",
		},
		{
			tag: "aside",
			id: "",
			classes: [],
			data: { slot: "sidebar" },
			role: "",
			box: { x: 0, y: 0, w: 240, h: 800 },
			backgroundColor: "rgba(26, 16, 51, 1)",
			backgroundImage: "none",
			color: "rgb(237, 237, 237)",
			opacity: "1",
			zIndex: "auto",
			position: "relative",
			token: "--app-sidebar-bg",
			opaque: true,
			paint: "rgba(26, 16, 51, 1)",
		},
	],
};

function setup(results: SelfCheckResult[], now: ModsSnapshot = GOOD) {
	const calls: string[] = [];
	const reviews: CustomizeReview[] = [];
	const inspected: { input: InspectInput; screen?: string }[] = [];
	let dirty = true;
	const status = "M styles/a.css";
	let pictures = 0;
	const page: SelfCheckPage = {
		begin: async () => {
			calls.push("begin");
		},
		check: async (before, options) => {
			calls.push(`check:${before.folder}${options?.narrow ? ":narrow" : ""}`);
			return results.shift() ?? PASS;
		},
		capture: async () => `picture-${++pictures}`,
		inspect: async (input, screen) => {
			inspected.push({ input, ...(screen ? { screen } : {}) });
			return REPORT;
		},
		show: async (screen) => {
			calls.push(`show:${screen}`);
			return async () => {
				calls.push(`restore:${screen}`);
			};
		},
		preview: async (before) => {
			calls.push(before ? "preview:before" : "preview:now");
		},
		release: () => {
			calls.push("release");
		},
	};
	const guard = createCustomizeGuard({
		page: () => page,
		dirty: async () => dirty,
		status: async () => status,
		lastGood: async () => GOOD,
		current: () => now,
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
		inspected,
		setDirty: (next: boolean) => {
			dirty = next;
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

	it("lets the hidden window go when the turn ends, whether or not anything changed", async () => {
		const changed = setup([PASS]);
		await changed.guard.start("t1");
		await changed.guard.afterTool("t1", "write");
		await changed.guard.beforeFinish("t1");
		expect(changed.calls.at(-1)).toBe("release");
		const unchanged = setup([]);
		unchanged.setDirty(false);
		await unchanged.guard.start("t1");
		await unchanged.guard.beforeFinish("t1");
		expect(unchanged.calls.at(-1)).toBe("release");
	});

	it("checks the narrow width once, as the turn ends, never after each file written or at a look", async () => {
		const { guard, calls } = setup([]);
		await guard.start("t1");
		await guard.afterTool("t1", "write");
		await guard.look(["chat"]);
		await guard.beforeFinish("t1");
		await guard.look(["chat"]);
		await guard.beforeFinish("t1");
		expect(calls.filter((call) => call.startsWith("check"))).toEqual([
			"check:/mods",
			"check:/mods",
			"check:/mods:narrow",
			"check:/mods",
		]);
	});

	it("does not check after a read, nor again when nothing changed since", async () => {
		const { guard, calls } = setup([PASS, PASS]);
		expect(await guard.afterTool("t1", "read")).toBeNull();
		await guard.afterTool("t1", "edit");
		expect(await guard.afterTool("t1", "bash")).toBeNull();
		expect(await guard.afterTool("t1", "app_customize")).toBeNull();
		expect(calls.filter((call) => call.startsWith("check"))).toHaveLength(1);
	});

	it("reports findings as information, not as a demand", async () => {
		const { guard } = setup([SOFT]);
		const note = await guard.afterTool("t1", "app_customize");
		expect(note).toContain("reads at 1.2:1");
		expect(note).toContain("finish whenever you are happy with it");
		expect(note).not.toMatch(/cannot finish|must|refuse/i);
	});

	it("never refuses to finish: no look, no critique, findings left unfixed", async () => {
		for (const result of [PASS, SOFT]) {
			const { guard, reviews } = setup([result]);
			await guard.start("t1");
			await guard.afterTool("t1", "write");
			// No look at all, and a first finish.
			expect(await guard.beforeFinish("t1")).toBeNull();
			expect(reviews).toHaveLength(1);
			expect(reviews[0]?.outcome).toBe("kept");
		}
	});

	it("never returns a note from beforeFinish, whatever the page looks like", async () => {
		for (const result of [PASS, SOFT, HARD]) {
			const { guard } = setup([result, result, result, result]);
			await guard.start("t0");
			for (let i = 0; i < 4; i++)
				expect(await guard.beforeFinish(`t${i}`)).toBeNull();
		}
	});

	it("puts the last good version back only when the page is broken, and tells the person why", async () => {
		const { guard, calls, reviews } = setup([HARD, HARD]);
		await guard.start("t1");
		await guard.afterTool("t1", "write");
		expect(await guard.beforeFinish("t1")).toBeNull();
		expect(calls).toContain("revert");
		expect(reviews[0]).toMatchObject({
			outcome: "reverted",
			problems: ["the Send/Stop button is hidden."],
		});
	});

	it("keeps a change whose findings are only about taste or contrast", async () => {
		const { guard, calls, reviews } = setup([SOFT]);
		await guard.beforeFinish("t1");
		expect(calls).not.toContain("revert");
		expect(reviews[0]?.outcome).toBe("kept");
	});

	it("ends a turn that changed nothing without a review", async () => {
		const { guard, reviews, setDirty } = setup([PASS]);
		setDirty(false);
		expect(await guard.beforeFinish("t1")).toBeNull();
		expect(reviews).toHaveLength(0);
	});

	it("concludes a turn once, however often it is asked", async () => {
		const { guard, reviews } = setup([PASS, PASS]);
		await guard.beforeFinish("t1");
		await guard.beforeFinish("t1");
		expect(reviews).toHaveLength(1);
	});

	it("look shows the change and the version without it, and the findings as text", async () => {
		const { guard, calls } = setup([SOFT]);
		await guard.start("t1");
		const result = await guard.look(["chat"]);
		expect(result.images.map((image) => image.label)).toEqual([
			"chat, with your change",
			"chat, without your change",
		]);
		expect(result.text).toContain("reads at 1.2:1");
		expect(calls).toContain("preview:before");
	});

	it("a look and the check after a write take turns: the check never repaints the page under a picture", async () => {
		const log: string[] = [];
		const tick = () => new Promise((done) => setTimeout(done, 5));
		let css = "after";
		const guard = createCustomizeGuard({
			page: () => ({
				begin: async () => {},
				check: async () => {
					await tick();
					css = "after";
					await tick();
					return PASS;
				},
				capture: async () => {
					await tick();
					log.push(css);
					return css;
				},
				inspect: async () => REPORT,
				show: async () => async () => {},
				preview: async (before) => {
					css = before ? "before" : "after";
					await tick();
				},
			}),
			dirty: async () => true,
			status: async () => "M styles/a.css",
			lastGood: async () => GOOD,
			current: () => GOOD,
			revert: async () => {},
			review: () => {},
		});
		for (const wait of [0, 5, 10, 15]) {
			const looked = guard.look(["chat"]);
			await new Promise((done) => setTimeout(done, wait));
			const [result] = await Promise.all([
				looked,
				guard.afterTool(`t${wait}`, "write"),
			]);
			expect(result.images.map((image) => image.base64)).toEqual([
				"after",
				"before",
			]);
		}
	});

	it("an inspect that opens a screen waits for a look to finish, so it never closes the sidebar under a picture", async () => {
		const log: string[] = [];
		const tick = () => new Promise((done) => setTimeout(done, 5));
		const guard = createCustomizeGuard({
			page: () => ({
				begin: async () => {},
				check: async () => PASS,
				capture: async () => {
					await tick();
					log.push("picture");
					return "picture";
				},
				inspect: async () => {
					log.push("inspect");
					return REPORT;
				},
				show: async () => {
					await tick();
					return async () => {
						log.push("restore");
					};
				},
				preview: async () => {},
			}),
			dirty: async () => true,
			status: async () => "",
			lastGood: async () => GOOD,
			current: () => GOOD,
			revert: async () => {},
			review: () => {},
		});
		const looked = guard.look(["sidebar"]);
		await tick();
		await Promise.all([looked, guard.inspect({ screen: "sidebar" })]);
		expect(log).toEqual(["picture", "picture", "restore", "inspect"]);
	});

	it("the person's before and after are of the screen the change is on", async () => {
		const { guard, calls, reviews } = setup([PASS, PASS], {
			...GOOD,
			styles: [
				{ path: "styles/a.css", css: '[data-slot="sidebar"] { color: red; }' },
			],
		});
		await guard.start("t1");
		calls.length = 0;
		await guard.afterTool("t1", "write");
		await guard.beforeFinish("t1");
		expect(
			calls.filter((call) => /^(show|restore|preview)/.test(call)),
		).toEqual([
			"show:sidebar",
			"preview:before",
			"preview:now",
			"restore:sidebar",
		]);
		// picture-1 was the turn's start (the chat, its sidebar closed).
		expect(reviews[0]).toMatchObject({
			after: "picture-2",
			before: "picture-3",
		});
	});

	describe("the person's card, by what changed", () => {
		const mod = (folder: string, manifest: object, code = "") => ({
			folder,
			files: { "mod.json": JSON.stringify(manifest), "index.js": code },
		});
		const plugin = (code = "") =>
			mod("weather", { id: "weather", name: "Weather", kind: "plugin" }, code);
		const reviewOf = async (now: ModsSnapshot) => {
			const { guard, reviews } = setup([PASS], now);
			await guard.start("t1");
			await guard.beforeFinish("t1");
			return reviews[0];
		};

		it("a plugin has nothing to picture: the card names it instead", async () => {
			expect(await reviewOf({ ...GOOD, mods: [plugin()] })).toMatchObject({
				outcome: "kept",
				before: null,
				after: null,
				plugins: [{ name: "Weather", change: "added" }],
			});
		});

		it("a plugin with a visible change: both the pictures and its name", async () => {
			const review = await reviewOf({
				...GOOD,
				mods: [plugin()],
				styles: [
					{ path: "styles/a.css", css: ".sidebar-chat { color: red; }" },
				],
			});
			expect(review?.before).toBeTruthy();
			expect(review?.after).toBeTruthy();
			expect(review?.plugins).toEqual([{ name: "Weather", change: "added" }]);
		});

		it("a new panel tab cannot be taken out of the page: only the after picture, with the panel open", async () => {
			const review = await reviewOf({
				...GOOD,
				mods: [
					mod("notes", {
						id: "notes",
						name: "Notes",
						kind: "mod",
						slots: [{ type: "panel.tab" }],
					}),
				],
			});
			expect(review).toMatchObject({ before: null, plugins: [] });
			expect(review?.after).toBeTruthy();
		});
	});

	describe("look with no screens named", () => {
		const styled = (css: string): ModsSnapshot => ({
			...GOOD,
			styles: [{ path: "styles/a.css", css }],
		});
		const shown = async (now: ModsSnapshot) => {
			const { guard, calls } = setup([], now);
			const { text } = await guard.look([]);
			return {
				text,
				screens: calls
					.filter((call) => call.startsWith("show:"))
					.map((call) => call.slice(5)),
			};
		};

		it("shows the regions the change is on: a sidebar change opens the sidebar", async () => {
			for (const css of [
				'[data-slot="sidebar"] { background-image: none; }',
				".sidebar-chat { color: red; }",
				":root { --list-hover-bg: red; }",
				":root { --app-canvas: #000; }",
			])
				expect((await shown(styled(css))).screens, css).toEqual(["sidebar"]);
			const several = await shown(
				styled(
					'[data-slot="sidebar"], [data-slot="right-panel"], [data-slot="settings"] { color: red; }',
				),
			);
			expect(several.screens).toEqual(["sidebar", "right-panel", "settings"]);
		});

		it("shows the chat for any other change, and when nothing is pending", async () => {
			const composer = styled('[data-slot="composer"] { color: red; }');
			expect((await shown(composer)).screens).toEqual(["chat"]);
			expect((await shown(GOOD)).screens).toEqual(["chat"]);
		});

		it("says what the chat picture leaves out and which screens it did not show", async () => {
			const { text } = await shown(GOOD);
			expect(text).toContain("a closed sidebar or right panel is not in it");
			expect(text).toContain(
				"Not shown: sidebar (opened), right-panel (opened), settings, narrow",
			);
			const sidebar = await shown(styled(".sidebar-chat { color: red; }"));
			expect(sidebar.text).not.toContain("a closed sidebar");
			expect(sidebar.text).toContain("Not shown: chat, right-panel (opened)");
		});
	});

	it("look with nothing pending shows the current version only", async () => {
		const { guard, setDirty } = setup([]);
		setDirty(false);
		const result = await guard.look(["sidebar"]);
		expect(result.images.map((image) => image.label)).toEqual([
			"sidebar, with your change",
		]);
		expect(result.text).toContain("No unsaved change");
	});

	it("counts looks and inspects, nothing else", async () => {
		const { guard } = setup([PASS, PASS]);
		await guard.start("t1");
		await guard.afterTool("t1", "write");
		await guard.look(["chat"]);
		await guard.inspect({ map: true });
		await guard.beforeFinish("t1");
		expect(guard.stats()).toEqual({
			changedTurns: 1,
			turnsWithLook: 1,
			looks: 1,
			inspects: 1,
		});
	});
});

describe("the inspect tool", () => {
	it("answers a point with the element stack, top to bottom, and names the opaque layer", async () => {
		const { guard, inspected } = setup([]);
		const text = await guard.inspect({
			point: { x: 40, y: 300 },
			screen: "sidebar",
		});
		expect(inspected).toEqual([
			{
				input: { point: { x: 40, y: 300 }, screen: "sidebar" },
				screen: "sidebar",
			},
		]);
		expect(text).toContain("Elements at (40, 300) in a 1200x800 window");
		expect(text.indexOf("1. nav.sidebar-nav")).toBeLessThan(
			text.indexOf('2. aside[data-slot="sidebar"]'),
		);
		expect(text).toContain(
			"background-color rgba(26, 16, 51, 1) (--app-sidebar-bg)",
		);
		expect(text).toContain("OPAQUE LAYER");
		expect(text).toContain("The topmost is 2.");
		expect(text).toContain("A background scene mod is running");
	});

	it("says so when the window is not open", async () => {
		const guard = createCustomizeGuard({
			page: () => null,
			dirty: async () => false,
			status: async () => "",
			lastGood: async () => GOOD,
			current: () => ({}),
			revert: async () => undefined,
			review: () => undefined,
		});
		expect(await guard.inspect({ map: true })).toContain("not open");
	});
});
