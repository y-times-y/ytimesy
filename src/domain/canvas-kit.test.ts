import { describe, expect, it } from "vitest";
import { canvasDocument } from "./canvas";
import {
	CANVAS_HEIGHT_MESSAGE,
	CANVAS_KIT_GUIDE,
	canvasKitHead,
	canvasThemeMessage,
	frameHeightMessage,
	frameReport,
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
		).toMatchObject({
			type: "ytimesy-canvas:theme",
			mode: "light",
			// The app's value, and the kit's light value for every token it gave none.
			vars: { text: "#111", bg: "#ffffff", surface: "#f6f6f6", c1: "#2563eb" },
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

describe("inline cards", () => {
	it("report their height only when inline, and carry the pill and sparkline kit", () => {
		expect(canvasKitHead()).not.toContain("ytimesy-canvas:height");
		const inline = canvasKitHead(undefined, { inline: true });
		expect(inline).toContain("ytimesy-canvas:height");
		expect(inline).toContain("ResizeObserver");
		expect(inline).toContain(":where(body){padding:16px");
		expect(canvasKitHead()).toContain(".yt-pill");
		expect(canvasKitHead()).toContain("--yt-info");
		expect(canvasKitHead()).toContain("window.yt={chart:chart,spark:spark");
	});

	it("reads a height message and nothing else", () => {
		expect(
			frameHeightMessage({ type: CANVAS_HEIGHT_MESSAGE, height: 311.2 }),
		).toBe(312);
		expect(frameHeightMessage({ type: "other", height: 5 })).toBeNull();
		expect(
			frameHeightMessage({ type: CANVAS_HEIGHT_MESSAGE, height: -1 }),
		).toBeNull();
		expect(
			frameHeightMessage({ type: CANVAS_HEIGHT_MESSAGE, height: "9" }),
		).toBeNull();
		expect(frameHeightMessage(null)).toBeNull();
	});
});

describe("inline cards cannot overflow by construction", () => {
	const inline = canvasKitHead(undefined, { inline: true });
	it("shrinks every box, wraps pills and keeps the author's rules on top", () => {
		expect(inline).toMatch(
			/:where\(\*,\*::before,\*::after\)\{box-sizing:border-box;min-width:0\}/,
		);
		expect(inline).toMatch(
			/\.yt-pill\{[^}]*max-width:100%[^}]*white-space:normal/,
		);
		expect(inline).toContain("minmax(min(220px,100%),1fr)");
		expect(inline).toContain(".yt-kv{");
		expect(inline).toContain(".yt-scroll{max-width:100%;overflow-x:auto}");
		expect(inline).toContain(":where(img,svg,video,canvas){max-width:100%}");
		// Zero-specificity base rules are wrapped in :where, so the document wins.
		expect(inline).not.toMatch(/(^|\})\s*\*\s*\{/);
	});
	it("has a runtime net: yt-fit once when the page is wider than the frame, overflow reported", () => {
		expect(inline).toContain(".yt-fit");
		expect(inline).toContain("d.scrollWidth>d.clientWidth+1");
		expect(inline).toContain('d.classList.add("yt-fit")');
		expect(inline).toContain("overflow:o");
		expect(canvasKitHead()).not.toContain("yt-fit");
	});
	it("reads the overflow flag in a frame report", () => {
		expect(
			frameReport({ type: CANVAS_HEIGHT_MESSAGE, height: 100, overflow: true }),
		).toEqual({ height: 100, overflow: true });
		expect(frameReport({ type: CANVAS_HEIGHT_MESSAGE, height: 100 })).toEqual({
			height: 100,
			overflow: false,
		});
		expect(frameReport({ type: "x", height: 1 })).toBeNull();
	});
});

describe("the inline frame's first report", () => {
	/** Runs the inline resize script against a fake window; returns what it posted. */
	function run(readyState: string) {
		const posts: { height: number }[] = [];
		const listeners: Record<string, (() => void)[]> = {};
		const on = (name: string, fn: () => void) => {
			listeners[name] ??= [];
			listeners[name].push(fn);
		};
		const root = {
			getBoundingClientRect: () => ({ height: 0 }),
			scrollHeight: 0,
			clientHeight: 0,
			scrollWidth: 10,
			clientWidth: 10,
			classList: { add() {} },
		};
		let fontsReady: () => void = () => {};
		const win = {
			parent: { postMessage: (m: { height: number }) => posts.push(m) },
			addEventListener: on,
			setTimeout: () => 0,
		};
		const doc = {
			readyState,
			documentElement: root,
			body: null,
			querySelectorAll: () => [],
			addEventListener: on,
			// The page script calls document.fonts.ready.then(...): the fake must be thenable.
			fonts: {
				ready: {
					// biome-ignore lint/suspicious/noThenProperty: fake of the FontFaceSet promise
					then: (fn: () => void) => {
						fontsReady = fn;
					},
				},
			},
		};
		const head = canvasKitHead(undefined, { inline: true });
		const script = [...head.matchAll(/<script>([\s\S]*?)<\/script>/g)]
			.map((m) => m[1])
			.find((code) => code?.includes("ytimesy-canvas:height"));
		new Function("window", "document", `with(window){${script}}`)(
			{ ...win, document: doc, ResizeObserver: undefined },
			doc,
		);
		return {
			posts,
			fire: (name: string) => {
				for (const fn of listeners[name] ?? []) fn();
			},
			fontsReady: () => fontsReady(),
			root,
		};
	}

	it("waits for the load and the fonts, so a half-built document never reports a height", () => {
		const frame = run("loading");
		frame.fire("DOMContentLoaded");
		expect(frame.posts).toHaveLength(0);
		frame.root.getBoundingClientRect = () => ({ height: 328 });
		frame.fire("load");
		expect(frame.posts).toHaveLength(0);
		frame.fontsReady();
		expect(frame.posts.map((post) => post.height)).toEqual([328]);
	});
});
