import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MOD_SHADERS_PATH } from "./mod-builtins";
import { MOD_DATA_CODES, MOD_DATA_LIMITS } from "./mod-data";
import { MOD_SDK_SCRIPT } from "./mod-frame";
import {
	MOD_CAPABILITIES,
	MOD_EVENTS,
	MOD_SLOT_TYPES,
	parseModManifest,
} from "./mod-manifest";
import { PART_KINDS } from "./mod-parts";
import { SHADER_EXAMPLE_FILES, SHADER_EXAMPLE_ID } from "./mod-shader-example";
import { SHADER_HELP } from "./mod-shader-help";
import {
	MOD_API_SECTIONS,
	modsGuideFiles,
	PLUGIN_API_SECTIONS,
} from "./mods-guide";
import {
	GROUP_BY_PROJECT_CSS,
	UI_CONTROLS,
	UI_REGIONS,
	UI_TOKENS,
} from "./ui-regions";

describe("the plugin section", () => {
	it("explains activate, tools, hooks, the agent's tool names and the limits", () => {
		const [, skill] = modsGuideFiles([
			...MOD_API_SECTIONS,
			...PLUGIN_API_SECTIONS,
		]);
		for (const words of [
			"exports.activate",
			"tools.register",
			"hooks.on",
			"plugin_<id>_<name>",
			"approve_plugin",
			"Always approve plugins",
		])
			expect(skill?.text, words).toContain(words);
	});
});

describe("the parts section", () => {
	it("names every part, its input, the app actions, fallback and why not the composer", () => {
		const [, skill] = modsGuideFiles(MOD_API_SECTIONS);
		for (const words of [
			...PART_KINDS.map((part) => `\`${part}\``),
			"ytimesy.part.onInput",
			"ytimesy.app.openThread",
			"ytimesy.app.openFile",
			'"decorate"',
			"Built-in",
			"The composer can't be replaced",
		])
			expect(skill?.text, words).toContain(words);
	});
});

describe("the Customize guide", () => {
	const [agents, skill] = modsGuideFiles(MOD_API_SECTIONS);

	it("teaches the background slot, button icons, the agent-turn hook, theme tokens in frames and tool calls in chat.read", () => {
		for (const words of [
			'data-agent-turn="running"',
			"drawn behind the whole app",
			'"icon"',
			"sparkles",
			'ytimesy.on("theme"',
			"tools: [{ turn, name, status",
			"reach `main` and the mod's pages",
		])
			expect(skill?.text, words).toContain(words);
	});
	it("says how rows name their project, with grouping by project as the use", () => {
		for (const words of ["data-project-id", GROUP_BY_PROJECT_CSS])
			expect(skill?.text, words).toContain(words);
	});
	it("is AGENTS.md plus a built-in skill the agent finds like any repository skill", () => {
		expect(agents?.path).toBe("AGENTS.md");
		expect(skill?.path).toBe(".agents/skills/customize-ytimesy/SKILL.md");
		expect(skill?.text).toMatch(/^---\nname: customize-ytimesy\ndescription: /);
		expect(agents?.text).toContain(skill?.path);
	});

	it("names every region, token, slot, capability and event the app has", () => {
		for (const name of [
			...Object.keys(UI_REGIONS).map((region) => `[data-slot="${region}"]`),
			...Object.keys(UI_CONTROLS).map(
				(control) => `[data-control="${control}"]`,
			),
			'[data-control="model-picker"] { order: 2; }',
			...Object.keys(UI_TOKENS),
			...MOD_SLOT_TYPES,
			...MOD_CAPABILITIES,
			...MOD_EVENTS,
		])
			expect(skill?.text, name).toContain(name);
	});
});

describe("the guide gives facts, not gates", () => {
	const [agents, skill] = modsGuideFiles(MOD_API_SECTIONS);
	it("no longer contains the restraint rules, the process gates or the critique", () => {
		for (const file of [agents, skill])
			for (const gone of [
				"Design brief",
				"Keep the app's scales",
				"steps of 4 px",
				"At most 2 accent colours",
				"One corner radius",
				"Do not mix square and round",
				"Change few things well",
				"One change per request",
				"Set tokens; target regions only when a token cannot do it",
				"50% opacity or more",
				"96% opacity or more",
				"judges a see-through surface against white",
				"You cannot finish while it fails",
				"does not let a turn",
				"after 3 failed attempts",
				"Look at your work",
				"Look, then critique",
				"fix three visible flaws",
				"Fix every finding",
				"Fix every warning",
			])
				expect(file?.text, `${file?.path}: ${gone}`).not.toContain(gone);
	});

	it("has no must or checklist wording about taste", () => {
		const text = skill?.text ?? "";
		expect(text).not.toMatch(/\b(you must|must always|always call)\b/i);
	});

	it("keeps the safety net and the self-check as information", () => {
		for (const file of [agents, skill])
			for (const words of [
				"## Safety net",
				"Keep and Undo",
				"Safe mode",
				"puts the last good version back",
				"These are notes",
			])
				expect(file?.text, `${file?.path}: ${words}`).toContain(words);
	});

	it("says what the app is made of, what inspect and look do, and trusts the model's taste", () => {
		const text = skill?.text ?? "";
		for (const words of [
			"## What the app is made of",
			"Layers and which ones hide a scene",
			"--list-text-secondary",
			"`inspect`",
			"Both are optional",
			"What the sandbox allows",
			"Allow full-access plugins",
			"You have good taste",
		])
			expect(text, words).toContain(words);
	});

	it("carries pixel-art recipes and a worked pixel sidebar", () => {
		const text = skill?.text ?? "";
		for (const words of [
			"image-rendering: pixelated",
			"crispEdges",
			"box-shadow",
			"fillRect",
			"background-repeat",
			"A worked sidebar: pixel RPG",
			"styles/pixel-rpg.css",
		])
			expect(text, words).toContain(words);
	});
});

describe("what there is to draw with", () => {
	const [agents, skill] = modsGuideFiles(MOD_API_SECTIONS);
	const text = skill?.text ?? "";
	const list = text.slice(
		text.indexOf("## What you have to draw with"),
		text.indexOf("## User styles"),
	);

	it("comes first in the guide, and in the folder's AGENTS.md", () => {
		expect(text.indexOf("## What you have to draw with")).toBeLessThan(700);
		expect(list.length).toBeGreaterThan(0);
		expect(agents?.text).toContain(list.trim());
	});

	it("names each tool, the dither of the agent's own scene first", () => {
		expect(list.indexOf("ytimesyShaders.dither(")).toBeLessThan(
			list.indexOf("ytimesyShaders.mount("),
		);
		for (const words of [
			"ytimesyShaders.dither(sourceCanvas, targetElement, { colors, size, type })",
			'ytimesyShaders.mount(element, "dithering"',
			"WebGL",
			"canvas",
			"SVG",
			"`background` mod",
			"Pixel art",
			"Fonts",
			"Motion",
			"`message.sent`",
			"`turn.started`",
			"`turn.finished`",
			'data-agent-turn="running"',
			"Parts",
		])
			expect(list, words).toContain(words);
		expect(list.replace(/```[\s\S]*?```/g, "").length).toBeLessThan(5000);
	});

	it("points only at sections the guide has", () => {
		const named = [...list.matchAll(/\(see "([^"]+)"/g)].map(
			([, title]) => title,
		);
		expect(named.length).toBeGreaterThan(5);
		for (const title of named)
			expect(text, title).toMatch(new RegExp(`^#{2,3} ${title}`, "m"));
	});

	it("says why: the whole window for a few words, one medium, what dots do, and small stays small", () => {
		for (const words of [
			"asks for the whole window to become that world",
			"one medium carried through everything",
			"Dither and halftone are the strongest medium",
			"A world with a medium of its own",
			"A small request (calmer, bigger text, move a panel) stays small.",
		])
			expect(list, words).toContain(words);
		expect(list).not.toMatch(/\b(always|must|never)\b/i);
	});

	it("does not say pages are 2D only: WebGL runs in them", () => {
		expect(text).not.toContain("Pages are 2D");
	});
});

describe("the Themes section", () => {
	it("explains the base colours, the light scheme, embedded fonts, contrast and frames", () => {
		const [, skill] = modsGuideFiles(MOD_API_SECTIONS);
		for (const words of [
			"## Themes",
			"--app-canvas",
			'"scheme": "light"',
			"url(data:font/woff2;base64,",
			"WCAG AA",
			"Mod pages follow the theme",
		])
			expect(skill?.text, words).toContain(words);
	});
});

const modsGuide = () => modsGuideFiles(MOD_API_SECTIONS);

describe("the live data section", () => {
	const [, skill] = modsGuideFiles([
		...MOD_API_SECTIONS,
		...PLUGIN_API_SECTIONS,
	]);
	const text = skill?.text ?? "";

	it("names the plugin API, the panel API, the capability, the limits and every typed code", () => {
		for (const words of [
			"Live data: a plugin that publishes + a panel that shows it",
			"ytimesy.data.publish(key, json)",
			"ytimesy.data.handle(name",
			"ytimesy.data.subscribe(pluginId, key, cb)",
			"ytimesy.data.get(pluginId, key)",
			"ytimesy.data.call(pluginId, name, args)",
			"data.read",
			'"data": ["pr-checks"]',
			"256 KB",
			"10 a second",
			"approve_plugin",
			"a card will ask them to approve it",
			"needs the desktop app",
			...MOD_DATA_CODES.map((code) => `\`${code}\``),
		])
			expect(text, words).toContain(words);
		expect(MOD_DATA_LIMITS.maxBytes).toBe(256 * 1024);
		expect(MOD_DATA_LIMITS.maxPerSecond).toBe(10);
	});

	it("matches what is implemented: the frame has get, subscribe and call; the plugin process has publish and handle; the capability exists", () => {
		expect(MOD_CAPABILITIES).toContain("data.read");
		expect(MOD_SDK_SCRIPT).toMatch(
			/data: Object\.freeze\(\{\s*get:[\s\S]*call:[\s\S]*subscribe:/,
		);
		const worker = readFileSync(
			path.join(
				import.meta.dirname,
				"../../packages/desktop/src/plugins/plugin-worker.ts",
			),
			"utf8",
		);
		expect(worker).toMatch(/publish\(key: string, value: unknown\)/);
		expect(worker).toMatch(/handle\(name: string/);
	});

	it("its example manifests are valid and the mod reads the plugin it names", () => {
		const manifests = [...text.matchAll(/`(\{ "id": "[^`]+\})`/g)].map(
			(found) => JSON.parse(found[1] as string),
		);
		const plugin = manifests.find((item) => item.kind === "plugin");
		const mod = manifests.find((item) => item.id === "pr-panel");
		expect(plugin && parseModManifest(plugin).ok).toBe(true);
		const parsed = mod && parseModManifest(mod);
		expect(parsed?.ok).toBe(true);
		expect(mod.data).toContain(plugin.id);
	});

	it("its example plugin and panel are valid JavaScript", () => {
		const code = (lang: string) =>
			[
				...text.matchAll(new RegExp(`\`\`\`${lang}\\n([\\s\\S]*?)\`\`\``, "g")),
			].map((found) => found[1] as string);
		const plugin = code("js").find((item) =>
			item.includes("ytimesy.data.publish"),
		);
		expect(
			() => new Function("require", "exports", plugin ?? "throw 1"),
		).not.toThrow();
		const panel = code("html").find((item) =>
			item.includes("ytimesy.data.subscribe"),
		);
		const script = /<script>([\s\S]*)<\/script>/.exec(panel ?? "")?.[1] ?? "";
		expect(() => new Function("ytimesy", "document", script)).not.toThrow();
	});
});

describe("the scenes section", () => {
	it("explains how to put a scene behind a region, which layers to clear, and carries a complete example", () => {
		const [, skill] = modsGuide();
		for (const words of [
			"Scenes and pixel art",
			"Behind a region or the whole app",
			"clear those and the scene appears",
			"`inspect` at a point",
			SHADER_EXAMPLE_ID,
			"scene.html",
			"theme.css",
		])
			expect(skill?.text, words).toContain(words);
	});

	it("shows how to mount the dithering shader", () => {
		const [, skill] = modsGuide();
		const text = skill?.text ?? "";
		expect(text).toContain('<script src="ytimesy/shaders.js"></script>');
		expect(text).toMatch(/ytimesyShaders\.mount\(/);
		for (const name of Object.keys(SHADER_HELP))
			expect(text, name).toContain(`"${name}"`);
		expect(text).not.toContain("can leave the background blank");
	});

	it("the example manifest is valid and draws without the shader bundle", () => {
		const manifest = parseModManifest(
			JSON.parse(SHADER_EXAMPLE_FILES["mod.json"] ?? "{}"),
		);
		expect(manifest.ok).toBe(true);
		if (manifest.ok && "slots" in manifest.manifest)
			expect(
				manifest.manifest.slots.map((slot: { type: string }) => slot.type),
			).toEqual(["background", "theme"]);
		expect(SHADER_EXAMPLE_FILES["scene.html"]).not.toContain(MOD_SHADERS_PATH);
	});
});
