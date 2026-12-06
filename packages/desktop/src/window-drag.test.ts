import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CHANNELS } from "./channels.ts";
import { createWindowDrag, type DragWindow } from "./window-drag.ts";

const SOURCE = path.dirname(fileURLToPath(import.meta.url));
const read = (...parts: string[]) =>
	fs.readFileSync(path.join(SOURCE, ...parts), "utf8");

class FakeWindow extends EventEmitter implements DragWindow {
	bounds = { x: 100, y: 200, width: 900, height: 700 };
	destroyed = false;
	fullScreen = false;
	maximized = false;
	calls: string[] = [];
	isDestroyed = () => this.destroyed;
	isFullScreen = () => this.fullScreen;
	isMaximized = () => this.maximized;
	getBounds = () => this.bounds;
	setBounds = (bounds: typeof this.bounds) => {
		this.bounds = bounds;
		this.calls.push("setBounds");
	};
	maximize = () => {
		this.maximized = true;
		this.calls.push("maximize");
	};
	unmaximize = () => {
		this.maximized = false;
		this.calls.push("unmaximize");
	};
	minimize = () => {
		this.calls.push("minimize");
	};
}

let cursor = { x: 500, y: 400 };
let action: string | undefined;
const drag = () =>
	createWindowDrag({ cursor: () => cursor, doubleClickAction: () => action });

beforeEach(() => {
	vi.useFakeTimers();
	cursor = { x: 500, y: 400 };
	action = undefined;
});
afterEach(() => vi.useRealTimers());

it("moves the window by the cursor delta and keeps its size", () => {
	const window = new FakeWindow();
	const d = drag();
	d.start(window);
	cursor = { x: 530, y: 380 };
	vi.advanceTimersByTime(12);
	expect(window.bounds).toEqual({ x: 130, y: 180, width: 900, height: 700 });
	cursor = { x: 480, y: 450 };
	vi.advanceTimersByTime(12);
	expect(window.bounds).toEqual({ x: 80, y: 250, width: 900, height: 700 });
});

it("does not touch the window while the cursor stands still", () => {
	const window = new FakeWindow();
	const d = drag();
	d.start(window);
	vi.advanceTimersByTime(500);
	expect(window.calls).toEqual([]);
});

it("stops moving after end, blur, close and the safety timeout", () => {
	const d = drag();
	for (const stopper of [
		(w: FakeWindow) => d.end(w),
		(w: FakeWindow) => w.emit("blur"),
		(w: FakeWindow) => w.emit("closed"),
		() => vi.advanceTimersByTime(60_000),
	]) {
		const window = new FakeWindow();
		cursor = { x: 500, y: 400 };
		d.start(window);
		stopper(window);
		expect(d.active(window)).toBe(false);
		cursor = { x: 600, y: 500 };
		vi.advanceTimersByTime(100);
		expect(window.calls).toEqual([]);
		expect(window.listenerCount("blur")).toBe(0);
		expect(window.listenerCount("closed")).toBe(0);
	}
	expect(vi.getTimerCount()).toBe(0);
});

it("never drags a fullscreen or destroyed window", () => {
	const d = drag();
	const full = new FakeWindow();
	full.fullScreen = true;
	d.start(full);
	const gone = new FakeWindow();
	gone.destroyed = true;
	d.start(gone);
	expect(d.active(full) || d.active(gone)).toBe(false);
	expect(vi.getTimerCount()).toBe(0);
});

it("a second start replaces the first session, and a window that dies mid-drag ends it", () => {
	const window = new FakeWindow();
	const d = drag();
	d.start(window);
	d.start(window);
	expect(vi.getTimerCount()).toBe(2); // one interval + one timeout
	window.destroyed = true;
	cursor = { x: 600, y: 600 };
	vi.advanceTimersByTime(12);
	expect(d.active(window)).toBe(false);
	expect(window.calls).toEqual([]);
});

it("double-click follows the macOS title bar preference", () => {
	const d = drag();
	const window = new FakeWindow();
	d.doubleClick(window);
	expect(window.calls).toEqual(["maximize"]);
	d.doubleClick(window);
	expect(window.calls).toEqual(["maximize", "unmaximize"]);
	action = "Minimize";
	d.doubleClick(window);
	expect(window.calls.at(-1)).toBe("minimize");
	action = "None";
	const before = window.calls.length;
	d.doubleClick(window);
	expect(window.calls.length).toBe(before);
	action = undefined;
	window.fullScreen = true;
	d.doubleClick(window);
	expect(window.calls.length).toBe(before);
});

it("answers the page only through the sender check, on macOS, in the app's own window", () => {
	const main = read("main.ts");
	const preload = read("preload.ts");
	for (const name of [
		"windowDragStart",
		"windowDragEnd",
		"windowZoom",
	] as const) {
		expect(CHANNELS[name]).toMatch(/^ytimesy:/);
		expect(preload).toContain(`CHANNELS.${name}`);
		expect(main.split(`CHANNELS.${name}`).length - 1).toBe(1);
	}
	const block = main.slice(main.indexOf("function registerWindowDrag"));
	expect(block).toMatch(/ipcMain\.on\(CHANNELS\.windowDragStart/);
	expect(block).toMatch(/fromApp\(event\)/);
	expect(block).toMatch(/process\.platform !== "darwin"/);
	expect(main).not.toMatch(/YTIMESY_DEV_/);
	// Exposed inside the same exact-origin gate as the rest of the bridge.
	expect(preload.match(/exposeInMainWorld/g)?.length).toBe(1);
	expect(preload.indexOf("startWindowDrag")).toBeGreaterThan(
		preload.indexOf("window.location.origin === appOrigin"),
	);
});
