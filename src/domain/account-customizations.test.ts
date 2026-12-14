import { describe, expect, it } from "vitest";
import {
	customizationsSignature,
	MAX_BUNDLE_CHARS,
	parseCustomizations,
} from "./account-customizations";

describe("parseCustomizations", () => {
	it("keeps well-formed styles and drops the rest", () => {
		expect(
			parseCustomizations({
				styles: [
					{ path: "styles/compact.css", css: ":root{}" },
					{ path: "../etc/passwd.css", css: "x" },
					{ path: "styles/a.css", css: 5 },
					"nonsense",
				],
			}),
		).toEqual({ styles: [{ path: "styles/compact.css", css: ":root{}" }] });
	});

	it("is null for something that is not a bundle", () => {
		expect(parseCustomizations(null)).toBeNull();
		expect(parseCustomizations([])).toBeNull();
		expect(parseCustomizations("x")).toBeNull();
	});

	it("is null for a bundle over the size limit", () => {
		const css = "x".repeat(200_000);
		const styles = Array.from({ length: 20 }, (_, i) => ({
			path: `styles/s${i}.css`,
			css,
		}));
		expect(20 * css.length).toBeGreaterThan(MAX_BUNDLE_CHARS);
		expect(parseCustomizations({ styles })).toBeNull();
	});
});

describe("mods kept with the account", () => {
	it("keeps mods' text files and the off list, and drops paths outside a mod", () => {
		expect(
			parseCustomizations({
				styles: [],
				mods: [
					{
						folder: "pr-checklist",
						files: { "mod.json": "{}", "../x": "no", "a/b.js": "1" },
					},
					{ folder: "Bad Name", files: { "mod.json": "{}" } },
				],
				off: ["pr-checklist", "../evil"],
			}),
		).toEqual({
			styles: [],
			mods: [
				{ folder: "pr-checklist", files: { "mod.json": "{}", "a/b.js": "1" } },
			],
			off: ["pr-checklist"],
		});
	});
});

describe("customizationsSignature", () => {
	it("keeps well-formed part choices and drops the rest", () => {
		expect(
			parseCustomizations({
				styles: [],
				parts: { "thread-list": "tidy:list", nonsense: "a:b" },
			}),
		).toEqual({ styles: [], parts: { "thread-list": "tidy:list" } });
		expect(parseCustomizations({ styles: [], parts: [1] })).toEqual({
			styles: [],
		});
	});

	it("changes when the bundle changes and not otherwise", () => {
		const a = { styles: [{ path: "styles/a.css", css: "a{}" }] };
		expect(customizationsSignature(a)).toBe(
			customizationsSignature({
				styles: [{ path: "styles/a.css", css: "a{}" }],
			}),
		);
		expect(customizationsSignature(a)).not.toBe(
			customizationsSignature({
				styles: [{ path: "styles/a.css", css: "b{}" }],
			}),
		);
	});
});
