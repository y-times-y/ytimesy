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

describe("the self-check in the guide", () => {
	const [agents, skill] = modsGuideFiles(MOD_API_SECTIONS);
	it("both files require look after every change and before finishing, and explain the checks and the way back", () => {
		for (const file of [agents, skill])
			for (const words of [
				"Call the `look` tool after every change and again before you finish",
				"You cannot finish while it fails",
				"after 3 failed attempts the app puts the last good version back",
				"Keep and Undo",
				"safe mode",
			])
				expect(file?.text, `${file?.path}: ${words}`).toContain(words);
	});
});

describe("the design brief in the guide", () => {
	const [agents, skill] = modsGuideFiles(MOD_API_SECTIONS);
	it("both files ask for the app's scales, two accents at most, one radius, contrast, a look against the request, and a one-line why", () => {
		for (const file of [agents, skill])
			for (const words of [
				"## Design brief",
				"Keep the app's scales",
				"At most 2 accent colours",
				"One corner radius",
				"Meet contrast",
				"compare the pictures with the request",
				"End with one line:** what you changed and why it looks right",
			])
				expect(file?.text, `${file?.path}: ${words}`).toContain(words);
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

describe("the scenes section", () => {
	it("tells a visual theme to use a shader or art background, keeps the readability rules, and carries a complete example", () => {
		const [, skill] = modsGuideFiles(MOD_API_SECTIONS);
		for (const words of [
			"Scenes: shader and art backgrounds",
			"Draw the scene with CSS and a canvas",
			"4.5:1",
			SHADER_EXAMPLE_ID,
			"Make it read at a glance",
			"50% opacity or more",
			"scene.html",
			"theme.css",
		])
			expect(skill?.text, words).toContain(words);
	});

	it("does not tell the agent to use the WebGL shader mount, and its example does not", () => {
		const [, skill] = modsGuideFiles(MOD_API_SECTIONS);
		const text = skill?.text ?? "";
		// The guide names the bundle only to say not to use it.
		expect(text).toContain("not reliable yet");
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

	it("the look rule says a turn cannot end without a look after the last edit", () => {
		const [agents] = modsGuideFiles(MOD_API_SECTIONS);
		expect(agents?.text).toContain("does not let a turn");
	});
});
