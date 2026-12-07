import { describe, expect, it } from "vitest";
import { canvasDocument } from "./canvas";
import {
	CANVAS_KIT_GUIDE,
	canvasKitHead,
	canvasThemeMessage,
} from "./canvas-kit";

describe("the canvas style kit", () => {
	it("is in every document, after the policy and before the page's own markup", () => {
		const html =
			"<!doctype html><html><head><style>p{color:red}</style></head><body><p>x</p></body></html>";
		const doc = canvasDocument(html);
		const csp = doc.indexOf("Content-Security-Policy");
		const kit = doc.indexOf('id="ytimesy-kit"');
		const own = doc.indexOf("<html>");
		expect(csp).toBeGreaterThan(-1);
		expect(kit).toBeGreaterThan(csp);
		expect(own).toBeGreaterThan(kit);
		// The doctype stays first.
		expect(doc.startsWith("<!doctype html>")).toBe(true);
	});

	it("sets the tokens before the first paint, for dark and for light", () => {
		expect(canvasKitHead()).toContain("--yt-bg:#080808");
		expect(canvasKitHead({ mode: "light" })).toContain("--yt-bg:#ffffff");
		expect(canvasKitHead({ mode: "light" })).toContain("--yt-scheme:light");
	});

	it("takes the app's own colors, and only plain color text for known names", () => {
		const head = canvasKitHead({
			mode: "dark",
			vars: {
				bg: "rgb(8, 8, 8)",
				accent: "red; background:url(x)",
				nope: "#fff",
			},
		});
		expect(head).toContain("--yt-bg:rgb(8, 8, 8)");
		expect(head).not.toContain("url(x)");
		expect(head).not.toContain("--yt-nope");
		expect(
			canvasThemeMessage({ mode: "light", vars: { text: "#111" } }),
		).toEqual({
			type: "ytimesy-canvas:theme",
			mode: "light",
			vars: { text: "#111" },
		});
	});

	it("styles only through :where() and .yt-* classes, so a page's own CSS wins, and can be switched off", () => {
		const head = canvasKitHead();
		expect(head).toContain(':where(html:not([data-yt-kit="off"]))');
		expect(head).toContain(".yt-card");
		expect(head).toContain(".yt-stat-value");
		expect(head).toContain(".yt-table");
		expect(head).toContain("window.yt={chart");
		// Offline: no remote address in the kit (the SVG namespace is a name, not a request).
		expect(head.replace("http://www.w3.org/2000/svg", "")).not.toMatch(
			/https?:\/\//,
		);
	});

	it("follows the app live through a message from its parent only", () => {
		const head = canvasKitHead();
		expect(head).toContain('"ytimesy-canvas:"');
		expect(head).toContain("e.source!==up");
	});

	it("has no emoji and a short guide for the model", () => {
		expect(canvasKitHead() + CANVAS_KIT_GUIDE).not.toMatch(
			/\p{Extended_Pictographic}/u,
		);
		expect(CANVAS_KIT_GUIDE.length).toBeLessThan(1_300);
		expect(CANVAS_KIT_GUIDE).toContain("data-yt-kit");
	});
});
