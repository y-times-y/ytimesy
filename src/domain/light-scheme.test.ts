import { describe, expect, it } from "vitest";
import {
	lightColor,
	lightDeclarationValue,
	lightSchemeSheet,
} from "./light-scheme";

describe("the built-in light look, made from the app's own dark CSS", () => {
	it("turns dark backgrounds near white and keeps their order", () => {
		const page = lightColor("#080808", "bg");
		const composer = lightColor("#1a1a1a", "bg");
		expect(page).toBe("#fbfbfb");
		expect(composer).toBe("#f3f3f3");
	});

	it("turns light text dark and mid greys to mid greys", () => {
		expect(lightColor("#ededed", "fg")).toBe("#141414");
		expect(lightColor("#8a8a8a", "fg")).toBe("#757575");
		expect(lightColor("#fff", "fg")).toBe("#141414");
	});

	it("turns see-through white into see-through black", () => {
		expect(lightColor("#ffffff14", "bg")).toBe("rgba(0, 0, 0, 0.078)");
		expect(lightColor("rgba(255, 255, 255, 0.5)", "fg")).toBe(
			"rgba(0, 0, 0, 0.5)",
		);
	});

	it("darkens bright coloured text so it reads on white, and lightens dark tints", () => {
		const red = lightColor("#f87171", "fg");
		expect(red).not.toBe("#f87171");
		expect(red).toMatch(/^#/);
		const tint = lightColor("#032800", "bg");
		expect(Number.parseInt(tint.slice(1, 3), 16)).toBeGreaterThan(200);
		expect(lightColor("#3b82f6", "bg")).toBe("#3b82f6");
	});

	it("softens shadows", () => {
		expect(lightDeclarationValue("box-shadow", "0 18px 48px #000000b3")).toBe(
			"0 18px 48px rgba(0, 0, 0, 0.246)",
		);
	});

	it("maps colours inside a value and leaves the rest", () => {
		expect(
			lightDeclarationValue("border", "1px solid rgba(255,255,255,.08)"),
		).toBe("1px solid rgba(0, 0, 0, 0.08)");
		expect(lightDeclarationValue("width", "12px")).toBeNull();
		expect(lightDeclarationValue("color", "var(--x, #ededed)")).toBe(
			"var(--x, #141414)",
		);
		expect(lightDeclarationValue("--background", "oklch(0.145 0 0)")).toBe(
			"#fbfbfb",
		);
	});

	it("writes overrides keyed on the light scheme, inside the same media queries", () => {
		const sheet = lightSchemeSheet(
			[
				".a, .b:hover { color: #ededed; width: 2px }",
				"@media (max-width: 600px) { .c { background: #111 !important } }",
				":root { --surface: #141414 }",
				".dark .d { border-color: #ffffff12 }",
				'html[data-desktop-platform="darwin"] .e { background: #0a0a0a }',
				"@keyframes spin { from { color: #fff } }",
				".f { width: 1px }",
				':root[data-theme="light"] .g { color: #111 }',
			].join("\n"),
		);
		expect(sheet).toContain(
			'html[data-app-scheme="light"] .a, html[data-app-scheme="light"] .b:hover { color: #141414; }',
		);
		expect(sheet).toContain(
			'@media (max-width: 600px) {\nhtml[data-app-scheme="light"] .c { background: #f7f7f7 !important; }\n}',
		);
		expect(sheet).toContain(
			':root[data-app-scheme="light"] { --surface: #f6f6f6; }',
		);
		expect(sheet).toContain('.dark[data-app-scheme="light"] .d {');
		expect(sheet).toContain(
			'html[data-app-scheme="light"][data-desktop-platform="darwin"] .e {',
		);
		expect(sheet).not.toContain("spin");
		expect(sheet).not.toContain(".f");
		expect(sheet).not.toContain(".g");
	});
});
