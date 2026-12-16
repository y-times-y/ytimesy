import { describe, expect, it } from "vitest";
import { cleanFrameTheme, frameThemeStyle } from "./frame-theme";
import { MOD_SDK_SCRIPT, modPageDocument } from "./mod-frame";

describe("the app's theme inside a mod's frame", () => {
	const theme = {
		scheme: "light" as const,
		tokens: {
			"--app-bg": "rgba(247, 246, 243, 1)",
			"--app-text": "rgba(35, 33, 30, 1)",
			"--app-font": '"Calm Sans", ui-sans-serif, sans-serif',
		},
	};

	it("keeps only --app-* tokens with plain values", () => {
		expect(
			cleanFrameTheme({
				scheme: "light",
				tokens: {
					"--app-bg": "#fff",
					"--app-text": "red;}</style><script>x()</script>",
					"--app-accent": "url(https://t.example/x)",
					color: "red",
					"--app-border": "rgba(0, 0, 0, 0.1)",
				},
			}),
		).toEqual({
			scheme: "light",
			tokens: { "--app-bg": "#fff", "--app-border": "rgba(0, 0, 0, 0.1)" },
		});
		expect(cleanFrameTheme({ scheme: "neon", tokens: {} }).scheme).toBe("dark");
	});

	it("is a style for the frame's root, after the built-in look", () => {
		const style = frameThemeStyle(theme);
		expect(style).toBe(
			'<style id="ytimesy-theme">:root{color-scheme:light;--app-bg:rgba(247, 246, 243, 1);--app-text:rgba(35, 33, 30, 1);--app-font:"Calm Sans", ui-sans-serif, sans-serif}</style>',
		);
		const page = modPageDocument("<p>hi</p>", {}, theme);
		expect(page.indexOf(style)).toBeGreaterThan(
			page.indexOf("--app-bg:#0a0a0a"),
		);
		expect(page.indexOf(style)).toBeLessThan(page.indexOf("<p>hi</p>"));
		expect(modPageDocument("<p>hi</p>", {})).not.toContain("ytimesy-theme");
	});

	it("the frame applies theme updates the app sends, and reads the font through --app-font", () => {
		expect(MOD_SDK_SCRIPT).toContain('message.type === "theme"');
		expect(MOD_SDK_SCRIPT).toContain("/^--app-[a-z-]+$/.test(name)");
		expect(modPageDocument("", {})).toContain("var(--app-font");
	});
});

describe("the frame's script", () => {
	it("parses (a broken script would crash every mod)", () => {
		const code = MOD_SDK_SCRIPT.replace(/^<script>/, "").replace(
			/<\/script>$/,
			"",
		);
		expect(() => new Function(code)).not.toThrow();
	});
});
