import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BrowserLine } from "../../../../src/domain/remote-channel.ts";
import { createRemoteBrowser } from "./remote-browser.ts";

/**
 * Another device of the person watches a chat's page in the built-in browser
 * (a picture each time it changes) and, with Control browser, takes it over:
 * the agent's use stops, clicks and keys go to the page, and handing back,
 * revoking or Stop on the computer gives it back.
 */
const CHAT = "abcdef12-0000-4000-8000-000000000000";
const VIEWER = { id: "viewer-1", label: "Chrome on Mac" };

function world() {
	let picture = "AAAA";
	const cdp: { method: string; params?: Record<string, unknown> }[] = [];
	const page = {
		url: () => "https://example.com/",
		title: () => "Example",
		cdp: async (method: string, params?: Record<string, unknown>) => {
			cdp.push({ method, ...(params ? { params } : {}) });
			if (method === "Page.captureScreenshot") return { data: picture };
			if (method === "Page.getLayoutMetrics")
				return { cssVisualViewport: { clientWidth: 1200, clientHeight: 800 } };
			return {};
		},
	};
	let hasPage = true;
	const control: string[] = [];
	const navigated: string[] = [];
	const browser = createRemoteBrowser({
		page: () => (hasPage ? (page as never) : null),
		ensurePage: () => {
			hasPage = true;
			return page as never;
		},
		navigate: async (_chatId, url) => {
			navigated.push(url);
		},
		takeControl: (chatId) => control.push(`take ${chatId}`),
		handBack: (chatId) => control.push(`back ${chatId}`),
		intervalMs: 100,
		now: () => 1_000,
	});
	return {
		browser,
		cdp,
		control,
		navigated,
		setPicture: (next: string) => {
			picture = next;
		},
		noPage: () => {
			hasPage = false;
		},
	};
}

function watch(browser: ReturnType<typeof world>["browser"]) {
	const lines: BrowserLine[] = [];
	const abort = new AbortController();
	const done = browser.watch(
		{ viewer: VIEWER, chatId: CHAT },
		{
			signal: abort.signal,
			emit: async (line) => {
				lines.push(line);
				return "ok";
			},
		},
	);
	return { lines, abort, done };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("sends a picture of the page only when it changed, with the page's size and when it was taken", async () => {
	const w = world();
	const { lines, abort, done } = watch(w.browser);
	await vi.advanceTimersByTimeAsync(350);
	expect(lines).toEqual([
		{
			kind: "frame",
			at: 1_000,
			mime: "image/jpeg",
			data: "AAAA",
			width: 1200,
			height: 800,
			url: "https://example.com/",
			title: "Example",
		},
	]);
	w.setPicture("BBBB");
	await vi.advanceTimersByTimeAsync(150);
	expect(lines.map((line) => line.kind === "frame" && line.data)).toEqual([
		"AAAA",
		"BBBB",
	]);
	abort.abort();
	await done;
});

it("a capture that never answers or has no picture does not stall the watch: the DevTools picture stands in", async () => {
	for (const capture of [
		() => new Promise<never>(() => undefined),
		async () => null,
	]) {
		const w = world();
		const lines: BrowserLine[] = [];
		const abort = new AbortController();
		const browser = createRemoteBrowser({
			page: () =>
				({
					url: () => "u",
					title: () => "t",
					cdp: async (method: string) =>
						method === "Page.captureScreenshot" ? { data: "DDDD" } : {},
				}) as never,
			ensurePage: () => ({}) as never,
			navigate: async () => undefined,
			takeControl: () => undefined,
			handBack: () => undefined,
			capture,
			now: () => 5,
		});
		void w;
		const done = browser.watch(
			{ viewer: VIEWER, chatId: CHAT },
			{
				signal: abort.signal,
				emit: async (line) => {
					lines.push(line);
					return "ok";
				},
			},
		);
		await vi.advanceTimersByTimeAsync(3_000);
		expect(lines[0]).toMatchObject({ kind: "frame", data: "DDDD" });
		abort.abort();
		await vi.advanceTimersByTimeAsync(3_000);
		await done;
	}
});

it("takes the app's own capture when it has one (a hidden page's DevTools picture can be stale)", async () => {
	const lines: BrowserLine[] = [];
	const abort = new AbortController();
	const browser = createRemoteBrowser({
		page: () =>
			({ url: () => "u", title: () => "t", cdp: async () => ({}) }) as never,
		ensurePage: () => ({}) as never,
		navigate: async () => undefined,
		takeControl: () => undefined,
		handBack: () => undefined,
		capture: async () => ({ data: "CCCC", width: 800, height: 600 }),
		now: () => 5,
	});
	const done = browser.watch(
		{ viewer: VIEWER, chatId: CHAT },
		{
			signal: abort.signal,
			emit: async (line) => {
				lines.push(line);
				return "ok";
			},
		},
	);
	await vi.advanceTimersByTimeAsync(10);
	expect(lines[0]).toMatchObject({ kind: "frame", data: "CCCC", width: 800 });
	abort.abort();
	await done;
});

it("says when the chat has no page, and pings a quiet watch", async () => {
	const w = world();
	w.noPage();
	const { lines, abort, done } = watch(w.browser);
	await vi.advanceTimersByTimeAsync(21_000);
	expect(lines[0]).toEqual({ kind: "empty" });
	expect(lines.filter((line) => line.kind === "empty")).toHaveLength(1);
	expect(lines.some((line) => line.kind === "ping")).toBe(true);
	abort.abort();
	await done;
});

it("taking control stops the agent's use; input reaches the page only for the browser that holds it", async () => {
	const w = world();
	expect(await w.browser.control(VIEWER, CHAT, true)).toBe(true);
	expect(w.control).toEqual([`take ${CHAT}`]);
	expect(w.browser.live()).toEqual([
		{ viewerId: VIEWER.id, label: VIEWER.label, chatId: CHAT },
	]);
	expect(
		await w.browser.input("viewer-2", CHAT, [{ type: "click", x: 5, y: 5 }]),
	).toBe(false);
	expect(
		await w.browser.input(VIEWER.id, CHAT, [
			{ type: "click", x: 10, y: 20 },
			{ type: "text", text: "hi" },
			{ type: "key", key: "Enter" },
		]),
	).toBe(true);
	const sent = w.cdp.filter((entry) => entry.method.startsWith("Input."));
	expect(sent.map((entry) => entry.method)).toEqual([
		"Input.dispatchMouseEvent",
		"Input.dispatchMouseEvent",
		"Input.insertText",
		"Input.dispatchKeyEvent",
		"Input.dispatchKeyEvent",
	]);
	expect(sent[0]?.params).toMatchObject({
		type: "mousePressed",
		x: 10,
		y: 20,
		button: "left",
		clickCount: 1,
	});
	expect(sent[3]?.params).toMatchObject({
		type: "keyDown",
		key: "Enter",
		windowsVirtualKeyCode: 13,
	});
});

it("goes to an address only for the browser that holds the page", async () => {
	const w = world();
	expect(await w.browser.navigate(VIEWER.id, CHAT, "https://example.org")).toBe(
		false,
	);
	await w.browser.control(VIEWER, CHAT, true);
	expect(await w.browser.navigate(VIEWER.id, CHAT, "https://example.org")).toBe(
		true,
	);
	expect(w.navigated).toEqual(["https://example.org"]);
});

it("handing back, a revoke and Stop give the page back to the agent", async () => {
	const w = world();
	await w.browser.control(VIEWER, CHAT, true);
	await w.browser.control(VIEWER, CHAT, false);
	expect(w.control).toEqual([`take ${CHAT}`, `back ${CHAT}`]);
	await w.browser.control(VIEWER, CHAT, true);
	expect(w.browser.closeViewer(VIEWER.id)).toBe(1);
	expect(w.browser.live()).toEqual([]);
	await w.browser.control(VIEWER, CHAT, true);
	w.browser.closeAll();
	expect(w.control.at(-1)).toBe(`back ${CHAT}`);
	expect(
		await w.browser.input(VIEWER.id, CHAT, [{ type: "click", x: 1, y: 1 }]),
	).toBe(false);
});
