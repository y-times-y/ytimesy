import { describe, expect, it } from "vitest";
import { MOD_SHADERS_PATH } from "./mod-builtins";
import {
	MOD_CAPABILITIES,
	MOD_EVENTS,
	MOD_SLOT_TYPES,
	parseModManifest,
} from "./mod-manifest";
import { PART_KINDS } from "./mod-parts";
import { SHADER_EXAMPLE_FILES, SHADER_EXAMPLE_ID } from "./mod-shader-example";
import {
	MOD_API_SECTIONS,
	modsGuideFiles,
	PLUGIN_API_SECTIONS,
} from "./mods-guide";
import { UI_CONTROLS, UI_REGIONS, UI_TOKENS } from "./ui-regions";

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
			"Allow full-access plugins",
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
			"A worked example: a lighthouse sidebar",
			"styles/lighthouse.css",
		])
			expect(text, words).toContain(words);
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

	it("does not tell the agent to use the WebGL shader mount, and its example does not", () => {
		const [, skill] = modsGuide();
		const text = skill?.text ?? "";
		// The guide names the bundle only to say it can leave the background blank.
		expect(text).toContain("can leave the background blank");
		expect(text).not.toContain('<script src="ytimesy/shaders.js"></script>');
		expect(text).not.toMatch(/ytimesyShaders\.mount\(/);
		expect(SHADER_EXAMPLE_FILES["scene.html"]).not.toContain("ytimesyShaders");
		expect(SHADER_EXAMPLE_FILES["scene.html"]).not.toContain("webgl");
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
