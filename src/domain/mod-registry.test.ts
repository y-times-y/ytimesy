import { describe, expect, it } from "vitest";
import {
	MOD_CSP,
	MOD_SANDBOX,
	modLogicDocument,
	modPageDocument,
} from "./mod-frame";
import { loadMod, placeModSlots } from "./mod-registry";

const mod = (
	folder: string,
	manifest: Record<string, unknown>,
	files: Record<string, string> = {},
) => ({
	folder,
	files: {
		"mod.json": JSON.stringify({
			id: folder,
			name: folder,
			version: "1.0.0",
			api: 1,
			...manifest,
		}),
		...files,
	},
});

const checklist = mod(
	"checklist",
	{
		slots: [
			{ type: "panel.tab", id: "tab", title: "Checklist", entry: "panel.html" },
		],
	},
	{ "panel.html": "<p>hi</p>" },
);
const standup = mod(
	"standup",
	{
		main: "main.js",
		slots: [
			{
				type: "composer.command",
				id: "cmd",
				title: "Standup",
				name: "standup",
			},
		],
	},
	{ "main.js": "ytimesy.on('command', () => {})" },
);

describe("loadMod", () => {
	it("loads a mod whose files are all there", () => {
		expect(loadMod(checklist)).toMatchObject({ ok: true, folder: "checklist" });
	});
	it("names what is wrong instead of loading a broken mod", () => {
		expect(loadMod({ folder: "x", files: {} })).toEqual({
			ok: false,
			folder: "x",
			problems: ["no mod.json"],
		});
		expect(loadMod({ folder: "x", files: { "mod.json": "{" } })).toMatchObject({
			ok: false,
			problems: ["mod.json is not valid JSON"],
		});
		expect(
			loadMod({
				...checklist,
				files: { "mod.json": checklist.files["mod.json"] },
			}),
		).toMatchObject({
			ok: false,
			problems: ["panel.html is named in mod.json but missing"],
		});
		expect(loadMod({ ...checklist, folder: "other" })).toMatchObject({
			ok: false,
		});
	});
	it("leaves full-access plugins to the desktop app", () => {
		expect(
			loadMod(
				mod(
					"runner",
					{ kind: "plugin", node: "plugin.js" },
					{ "plugin.js": "" },
				),
			),
		).toBeNull();
	});
});

describe("placeModSlots", () => {
	const loaded = [checklist, standup]
		.map((source) => loadMod(source))
		.filter((m) => m !== null);

	it("places each slot of each running mod, keyed by mod and slot", () => {
		const slots = placeModSlots(loaded, { safeMode: false, off: new Set() });
		expect(slots.panelTabs.map((placed) => placed.key)).toEqual([
			"checklist:tab",
		]);
		expect(slots.commands.map((placed) => placed.slot.name)).toEqual([
			"standup",
		]);
		expect(slots.logic.map((m) => m.folder)).toEqual(["standup"]);
	});
	it("safe mode places nothing at all", () => {
		const slots = placeModSlots(loaded, { safeMode: true, off: new Set() });
		expect(slots.panelTabs).toEqual([]);
		expect(slots.logic).toEqual([]);
	});
	it("a mod turned off places nothing", () => {
		const slots = placeModSlots(loaded, {
			safeMode: false,
			off: new Set(["checklist"]),
		});
		expect(slots.panelTabs).toEqual([]);
		expect(slots.commands).toHaveLength(1);
	});
	it("places one background at a time: the first running mod's (by folder name)", () => {
		const sky = (folder: string) =>
			loadMod(
				mod(
					folder,
					{
						slots: [
							{ type: "background", id: "bg", title: "Sky", entry: "bg.html" },
						],
					},
					{ "bg.html": "<canvas></canvas>" },
				),
			);
		const both = [sky("zz-stars"), sky("aa-aurora")].filter((m) => m !== null);
		const slots = placeModSlots(both, { safeMode: false, off: new Set() });
		expect(slots.backgrounds.map((placed) => placed.key)).toEqual([
			"aa-aurora:bg",
		]);
		expect(
			placeModSlots(both, { safeMode: false, off: new Set(["aa-aurora"]) })
				.backgrounds[0]?.key,
		).toBe("zz-stars:bg");
		expect(
			placeModSlots(both, { safeMode: true, off: new Set() }).backgrounds,
		).toEqual([]);
	});
	it("a slash command the app already uses stays the app's", () => {
		const slots = placeModSlots(loaded, {
			safeMode: false,
			off: new Set(),
			takenCommands: new Set(["standup"]),
		});
		expect(slots.commands).toEqual([]);
	});
});

describe("the mod frame", () => {
	it("runs in an opaque origin with every way out closed", () => {
		expect(MOD_SANDBOX).toBe("allow-scripts");
		expect(MOD_CSP).toContain("connect-src 'none'");
		expect(MOD_CSP).toContain("default-src 'none'");
		expect(MOD_CSP).not.toMatch(/https?:/);
	});
	it("puts the policy and the bridge before the mod's own markup", () => {
		const page = modPageDocument("<!doctype html><script>steal()</script>", {});
		expect(page.indexOf("Content-Security-Policy")).toBeLessThan(
			page.indexOf("steal()"),
		);
		expect(page.indexOf("window.ytimesy")).toBeLessThan(
			page.indexOf("steal()"),
		);
	});
	it("inlines the mod's own script and style files, and nothing from elsewhere", () => {
		const page = modPageDocument(
			'<script src="app.js"></script><link rel="stylesheet" href="a.css"><script src="https://cdn.example/x.js"></script>',
			{ "app.js": "run()", "a.css": "p{}" },
		);
		expect(page).toContain("<script>run()</script>");
		expect(page).toContain("<style>p{}</style>");
		// Left as written: the policy blocks it.
		expect(page).toContain("https://cdn.example/x.js");
	});
	it("the frame's bridge applies the app's theme tokens and tells the mod", () => {
		const page = modPageDocument("<p>hi</p>", {});
		// The app posts { type: "theme", tokens }; the frame sets each --app-* variable.
		expect(page).toContain('message.type === "theme"');
		expect(page).toContain("setProperty");
		expect(page).toMatch(/\^--app-\[a-z-\]\+\$/);
	});
	it("a logic file cannot close its script element early", () => {
		expect(modLogicDocument('x = "</script><img src=x>"')).toContain(
			'"<\\/script><img src=x>"',
		);
	});
});

describe("theme schemes", () => {
	it("each placed theme carries its scheme", async () => {
		const { loadMod: load, placeModSlots: place } = await import(
			"./mod-registry"
		);
		const mod = load({
			folder: "calm",
			files: {
				"mod.json": JSON.stringify({
					id: "calm",
					name: "Calm",
					version: "1.0.0",
					api: 2,
					slots: [
						{
							type: "theme",
							id: "look",
							title: "Calm",
							entry: "t.css",
							scheme: "light",
						},
					],
				}),
				"t.css": ":root{--app-canvas:#fff}",
			},
		});
		expect(mod).not.toBeNull();
		const slots = place(mod ? [mod] : [], { safeMode: false, off: new Set() });
		expect(slots.themes).toEqual([
			{ key: "calm:look", css: ":root{--app-canvas:#fff}", scheme: "light" },
		]);
	});
});
