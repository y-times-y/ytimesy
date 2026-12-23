import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { UI_CONTROLS, UI_REGIONS, UI_TOKENS } from "./ui-regions";

const SRC = join(import.meta.dirname, "..");

function sourceFiles(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) return sourceFiles(path);
		return /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) ? [path] : [];
	});
}

describe("the customization hooks (user styles and themes depend on these names)", () => {
	const markup = sourceFiles(join(SRC, "features"))
		.map((file) => readFileSync(file, "utf8"))
		.join("\n");

	it("pins the region list", () => {
		expect(Object.keys(UI_REGIONS)).toEqual([
			"sidebar",
			"sidebar-lists",
			"thread-list",
			"thread-row",
			"super-agent-row",
			"composer",
			"messages",
			"message",
			"right-panel",
			"right-panel-tabs",
			"right-panel-tab",
			"header",
			"settings",
		]);
	});

	for (const region of Object.keys(UI_REGIONS))
		it(`the app still marks the ${region} region with data-slot="${region}"`, () => {
			expect(markup).toContain(`data-slot="${region}"`);
		});

	it("pins the control list", () => {
		expect(Object.keys(UI_CONTROLS)).toEqual([
			"composer-box",
			"composer-input",
			"composer-toolbar",
			"composer-controls",
			"model-controls",
			"model-picker",
			"attach",
			"send",
			"stop",
			"place-toggle",
			"thread-icon",
			"thread-title",
			"thread-meta",
			"thread-badge",
			"thread-actions",
			"settled-toggle",
			"header-title",
			"header-thread-id",
			"right-panel-toggle",
			"right-panel-expand",
			"right-panel-overview",
			"right-panel-new-tab",
		]);
	});

	for (const control of Object.keys(UI_CONTROLS))
		it(`the app still marks the ${control} control with data-control="${control}"`, () => {
			expect(markup).toContain(`data-control="${control}"`);
		});

	it("the right panel's tabs say which view they are", () => {
		expect(markup).toContain("data-tab={view}");
	});

	it("the new-chat toolbar is one row CSS order can rearrange, only with customization on", () => {
		const sheet = readFileSync(join(SRC, "features/mods/controls.css"), "utf8");
		const rules = sheet.replace(/\/\*[\s\S]*?\*\//g, "");
		// Every rule is behind the flag, so the page is unchanged without it.
		for (const selector of rules.match(/[^{}]+(?=\{)/g) ?? [])
			if (!selector.trim().startsWith("@media"))
				expect(selector).toContain('html[data-customization="on"]');
		expect(rules).toContain('[data-control="composer-controls"]');
		expect(rules).toMatch(/display:\s*contents/);
		expect(rules).toMatch(/order:\s*2/);
		const root = readFileSync(join(SRC, "routes/__root.tsx"), "utf8");
		expect(root).toContain(
			'data-customization={customization ? "on" : undefined}',
		);
		const styles = readFileSync(join(SRC, "styles.css"), "utf8");
		expect(styles).toContain('@import "./features/mods/controls.css";');
	});

	it("pins the token list, and the token sheet uses every token", () => {
		expect(Object.keys(UI_TOKENS)).toEqual([
			"--app-bg",
			"--app-text",
			"--app-text-muted",
			"--app-accent",
			"--app-surface",
			"--app-border",
			"--app-sidebar-bg",
			"--app-panel-bg",
			"--app-composer-bg",
			"--app-font",
			"--app-font-mono",
			"--app-font-size",
			"--app-row-height",
			"--app-gap",
			"--app-radius",
			"--app-canvas",
			"--app-ink",
			"--app-radius-lg",
			"--app-shadow",
			"--app-mark-1",
			"--app-mark-2",
			"--app-mark-3",
			"--app-mark-4",
			"--app-mark-5",
			"--app-mark-ink",
			"--app-code-bg",
			"--app-code-text",
			"--app-code-comment",
			"--app-code-keyword",
			"--app-code-string",
			"--app-code-number",
			"--app-code-function",
			"--app-code-type",
			"--app-code-variable",
			"--app-terminal-bg",
			"--app-terminal-text",
			...Array.from({ length: 16 }, (_, i) => `--app-ansi-${i}`),
		]);
		const sheet = readFileSync(
			join(SRC, "features/mods/app-tokens.css"),
			"utf8",
		).replace(/var\(\s+/g, "var(");
		// Code and terminal colours are read by script when drawn.
		const readers = [
			"features/sessions/code-theme-vars.ts",
			"features/workspace/terminal-options.ts",
		]
			.map((file) => readFileSync(join(SRC, file), "utf8"))
			.join("\n");
		for (const token of Object.keys(UI_TOKENS))
			if (!/^--app-(code-(?!bg)|terminal-|ansi-)/.test(token))
				expect(sheet, token).toContain(`var(${token}`);
			else expect(readers, token).toContain(`"${token}"`);
	});

	// The token sheet loads only with the customization flag, so a signed-out
	// visitor never gets it: without these in styles.css every logo is black.
	it("the logo's colours are in the app's own sheet, the same as the token sheet's", () => {
		const facets = (file: string) =>
			readFileSync(join(SRC, file), "utf8").match(
				/--mark-[1-5]:\s*var\(--app-mark-[1-5], #[0-9a-f]{6}\)/g,
			);
		expect(facets("styles.css")).toHaveLength(5);
		expect(facets("styles.css")).toEqual(
			facets("features/mods/app-tokens.css"),
		);
	});

	it("the token sheet is linked after the app's own sheet, so its rules win", () => {
		const root = readFileSync(join(SRC, "routes/__root.tsx"), "utf8");
		expect(root.indexOf("href: appTokensCss")).toBeGreaterThan(
			root.indexOf("href: appCss"),
		);
	});
});
