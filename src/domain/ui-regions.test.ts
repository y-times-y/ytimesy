import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { UI_REGIONS, UI_TOKENS } from "./ui-regions";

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
		]);
		const sheet = readFileSync(
			join(SRC, "features/mods/app-tokens.css"),
			"utf8",
		);
		for (const token of Object.keys(UI_TOKENS))
			expect(sheet.replace(/var\(\s+/g, "var("), token).toContain(
				`var(${token}`,
			);
	});

	it("the token sheet is linked after the app's own sheet, so its rules win", () => {
		const root = readFileSync(join(SRC, "routes/__root.tsx"), "utf8");
		expect(root.indexOf("href: appTokensCss")).toBeGreaterThan(
			root.indexOf("href: appCss"),
		);
	});
});
