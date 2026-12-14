import { describe, expect, it } from "vitest";
import { checkModCall } from "./mod-bridge-protocol";
import { MOD_API_VERSION, parseModManifest } from "./mod-manifest";
import { loadMod, placeModSlots } from "./mod-registry";
import { shortcutTaken } from "./mod-surface-registry";
import { parseModShortcut } from "./mod-surface-slots";

const base = {
	id: "surfaces",
	name: "Surfaces",
	version: "1.0.0",
	api: 2,
};

const parse = (manifest: Record<string, unknown>) =>
	parseModManifest({ ...base, ...manifest });

const problems = (manifest: Record<string, unknown>) => {
	const parsed = parse(manifest);
	return parsed.ok ? [] : parsed.problems;
};

describe("API 2 surfaces in mod.json", () => {
	it("speaks API 2 and still loads an API 1 mod", () => {
		expect(MOD_API_VERSION).toBe(2);
		expect(
			parseModManifest({
				...base,
				api: 1,
				slots: [
					{ type: "panel.tab", id: "tab", title: "Tab", entry: "tab.html" },
				],
			}).ok,
		).toBe(true);
	});

	it("refuses an API 2 slot in an API 1 mod, saying which API it needs", () => {
		expect(
			problems({
				api: 1,
				slots: [{ type: "page", id: "notes", title: "Notes", entry: "p.html" }],
			}),
		).toEqual(['slot 1: page needs "api": 2']);
	});

	it("reads a reply block for a fence and one for a directive", () => {
		const parsed = parse({
			slots: [
				{
					type: "reply.block",
					id: "chart",
					title: "Chart",
					entry: "chart.html",
					fence: "chart",
					hint: 'JSON: {"type":"bar","labels":[...],"series":[{"name":"","values":[]}]}',
				},
				{
					type: "reply.block",
					id: "board",
					title: "Board",
					entry: "board.html",
					directive: "kanban",
					hint: "one line per card: column | card",
				},
			],
		});
		expect(parsed.ok && parsed.manifest.kind === "mod").toBe(true);
		if (!parsed.ok || parsed.manifest.kind !== "mod") return;
		expect(parsed.manifest.slots).toEqual([
			expect.objectContaining({ fence: "chart", directive: null }),
			expect.objectContaining({ fence: null, directive: "kanban" }),
		]);
	});

	it("needs exactly one block name, a free one, and a hint", () => {
		const block = {
			type: "reply.block",
			id: "b",
			title: "B",
			entry: "b.html",
			hint: "x",
		};
		expect(problems({ slots: [block] })[0]).toMatch(/either a "fence"/);
		expect(
			problems({ slots: [{ ...block, fence: "a1", directive: "b1" }] })[0],
		).toMatch(/either a "fence"/);
		expect(problems({ slots: [{ ...block, fence: "json" }] })[0]).toMatch(
			/the app draws itself/,
		);
		expect(problems({ slots: [{ ...block, fence: "Chart!" }] })[0]).toMatch(
			/one word/,
		);
		expect(
			problems({ slots: [{ ...block, fence: "chart", hint: "" }] })[0],
		).toMatch(/hint is required/);
		expect(
			problems({
				slots: [{ ...block, fence: "chart", hint: "x".repeat(161) }],
			})[0],
		).toMatch(/hint is required/);
	});

	it("keeps a hint to one line", () => {
		const parsed = parse({
			slots: [
				{
					type: "reply.block",
					id: "b",
					title: "B",
					entry: "b.html",
					fence: "chart",
					hint: "two\nlines",
				},
			],
		});
		expect(
			parsed.ok && parsed.manifest.kind === "mod" && parsed.manifest.slots[0],
		).toMatchObject({ hint: "two lines" });
	});

	it("reads a page with an icon from the list, and refuses another", () => {
		const page = { type: "page", id: "notes", title: "Notes", entry: "p.html" };
		const parsed = parse({ slots: [page] });
		expect(
			parsed.ok && parsed.manifest.kind === "mod" && parsed.manifest.slots[0],
		).toMatchObject({ icon: "blocks" });
		expect(problems({ slots: [{ ...page, icon: "rocket" }] })[0]).toMatch(
			/icon must be one of/,
		);
	});

	it("needs a logic file for palette rows, thread menus, selections and composer menus", () => {
		for (const type of [
			"command.palette",
			"thread.action",
			"selection.action",
			"composer.menu",
		])
			expect(problems({ slots: [{ type, id: "a", title: "A" }] })).toContain(
				'actions, commands and status items need a logic file in "main" (for example "main.js")',
			);
	});

	it("needs threads.read for thread badges", () => {
		expect(
			problems({
				main: "main.js",
				slots: [{ type: "thread.badge", id: "age", title: "Age" }],
			}),
		).toEqual(['thread badges need the "threads.read" capability']);
		expect(
			problems({
				main: "main.js",
				capabilities: ["threads.read"],
				slots: [{ type: "thread.badge", id: "age", title: "Age" }],
			}),
		).toEqual([]);
	});
});

describe("mod shortcuts", () => {
	it("takes Mod with Shift or Alt and one letter or digit", () => {
		expect(parseModShortcut("mod+shift+u")).toEqual({
			key: "u",
			mod: true,
			shift: true,
			alt: false,
		});
		expect(parseModShortcut("mod+alt+7")).toMatchObject({ alt: true });
		for (const refused of [
			"mod+u",
			"shift+u",
			"mod+shift+enter",
			"mod+shift+shift+u",
			"ctrl+shift+u",
			42,
		])
			expect(parseModShortcut(refused)).toBeNull();
	});

	it("knows the app's and the browser's own", () => {
		expect(
			shortcutTaken({ key: "d", mod: true, shift: true, alt: false }),
		).toBe(true);
		expect(
			shortcutTaken({ key: "t", mod: true, shift: true, alt: false }),
		).toBe(true);
		expect(
			shortcutTaken({ key: "u", mod: true, shift: true, alt: false }),
		).toBe(false);
	});
});

const mod = (
	folder: string,
	manifest: Record<string, unknown>,
	files: Record<string, string> = {},
) =>
	loadMod({
		folder,
		files: {
			"mod.json": JSON.stringify({
				...base,
				id: folder,
				name: folder,
				...manifest,
			}),
			"main.js": "",
			"b.html": "",
			...files,
		},
	});

describe("placing the surfaces", () => {
	const block = (id: string, fence: string) => ({
		type: "reply.block",
		id,
		title: id,
		entry: "b.html",
		fence,
		hint: "data",
	});
	it("gives a block name and a shortcut to their first owner", () => {
		const first = mod("a-charts", {
			main: "main.js",
			slots: [
				block("chart", "chart"),
				{
					type: "command.palette",
					id: "go",
					title: "Go",
					shortcut: "mod+shift+u",
				},
			],
		});
		const second = mod("b-charts", {
			main: "main.js",
			slots: [
				block("chart", "chart"),
				block("graph", "graph"),
				{
					type: "command.palette",
					id: "go",
					title: "Go",
					shortcut: "mod+shift+u",
				},
				{
					type: "command.palette",
					id: "dup",
					title: "Duplicate app's",
					shortcut: "mod+shift+d",
				},
			],
		});
		const slots = placeModSlots(
			[second, first].filter((m) => m !== null),
			{
				safeMode: false,
				off: new Set(),
			},
		);
		expect(slots.replyBlocks.map((placed) => placed.key)).toEqual([
			"a-charts:chart",
			"b-charts:graph",
		]);
		expect(
			slots.paletteCommands.map((placed) => [
				placed.key,
				placed.slot.shortcut?.key ?? null,
			]),
		).toEqual([
			["a-charts:go", "u"],
			["b-charts:go", null],
			["b-charts:dup", null],
		]);
	});

	it("places nothing in safe mode", () => {
		const one = mod("a-charts", { slots: [block("chart", "chart")] });
		expect(
			placeModSlots(one ? [one] : [], { safeMode: true, off: new Set() })
				.replyBlocks,
		).toEqual([]);
	});
});

describe("the surfaces' calls", () => {
	const parsed = parse({
		main: "main.js",
		capabilities: ["threads.read"],
		slots: [
			{ type: "page", id: "notes", title: "Notes", entry: "p.html" },
			{ type: "thread.badge", id: "age", title: "Age" },
			{ type: "overlay", id: "timer", title: "Timer", entry: "o.html" },
		],
	});
	if (!parsed.ok || parsed.manifest.kind !== "mod") throw new Error("bad");
	const manifest = parsed.manifest;

	it("sets a badge only on the mod's own page, as a whole count", () => {
		expect(
			checkModCall(manifest, "badge.set", { slot: "notes", count: 3.4 }),
		).toEqual({
			ok: true,
			call: { method: "badge.set", slot: "notes", count: 3 },
		});
		expect(
			checkModCall(manifest, "badge.set", { slot: "other", count: 1 }).ok,
		).toBe(false);
	});

	it("lists and badges threads only with threads.read", () => {
		expect(checkModCall(manifest, "threads.list", {}).ok).toBe(true);
		expect(
			checkModCall(manifest, "threads.badge", {
				slot: "age",
				thread: "chat-1",
				text: "  Stale for a long while  ",
				tone: "loud",
			}),
		).toEqual({
			ok: true,
			call: {
				method: "threads.badge",
				slot: "age",
				thread: "chat-1",
				text: "Stale for a long",
				tone: "neutral",
			},
		});
		const without = parse({
			slots: [{ type: "page", id: "notes", title: "Notes", entry: "p.html" }],
		});
		if (!without.ok || without.manifest.kind !== "mod") throw new Error("bad");
		expect(checkModCall(without.manifest, "threads.list", {})).toEqual({
			ok: false,
			reason: 'this mod did not ask for "threads.read"',
		});
	});

	it("shows and hides only its own overlay", () => {
		expect(checkModCall(manifest, "overlay.hide", { slot: "timer" }).ok).toBe(
			true,
		);
		expect(checkModCall(manifest, "overlay.show", { slot: "x" }).ok).toBe(
			false,
		);
	});
});
