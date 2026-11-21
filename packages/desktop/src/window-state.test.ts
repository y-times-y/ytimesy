import { expect, it } from "vitest";
import {
	DEFAULT_WINDOW_STATE,
	fitToWorkArea,
	keepOnScreen,
	parseWindowState,
	visibleOn,
} from "./window-state.ts";

it("restores a sane saved state and drops a broken one", () => {
	expect(
		parseWindowState(
			'{"x":10,"y":20,"width":1200,"height":800,"maximized":true}',
		),
	).toEqual({ x: 10, y: 20, width: 1200, height: 800, maximized: true });
	expect(parseWindowState('{"width":10,"height":10}')).toBe(
		DEFAULT_WINDOW_STATE,
	);
	expect(parseWindowState("{")).toBe(DEFAULT_WINDOW_STATE);
	expect(parseWindowState(null)).toBe(DEFAULT_WINDOW_STATE);
});

it("places the window only where a display still shows its title bar", () => {
	const displays = [{ x: 0, y: 0, width: 1440, height: 900 }];
	const at = (x: number, y: number) => ({
		x,
		y,
		width: 800,
		height: 600,
		maximized: false,
	});
	expect(visibleOn(at(100, 100), displays)).toBe(true);
	expect(visibleOn(at(3000, 100), displays)).toBe(false);
	expect(visibleOn(DEFAULT_WINDOW_STATE, displays)).toBe(false);
});

it("opens no larger than the screen, so the title bar can always be grabbed", () => {
	// The default 1360x880 on a 1366x768 laptop (work area minus the taskbar).
	expect(
		fitToWorkArea(DEFAULT_WINDOW_STATE, { width: 1366, height: 728 }),
	).toEqual({
		width: 1360,
		height: 669,
	});
	expect(
		fitToWorkArea(
			{ width: 2400, height: 1600, maximized: false },
			{ width: 1440, height: 875 },
		),
	).toEqual({ width: 1324, height: 805 });
	// A tiny screen still gets the window's minimum.
	expect(
		fitToWorkArea(DEFAULT_WINDOW_STATE, { width: 320, height: 300 }),
	).toEqual({
		width: 480,
		height: 400,
	});
});

it("puts a window back where its title bar can be grabbed, whatever moved it", () => {
	const screen = { x: 0, y: 0, width: 1440, height: 818 };
	// Already fine: left alone.
	expect(
		keepOnScreen({ x: 40, y: 55, width: 1360, height: 752 }, [screen]),
	).toBeNull();
	// Resized to the whole screen by something else: shrunk and centred.
	expect(
		keepOnScreen({ x: 0, y: 0, width: 1440, height: 900 }, [screen]),
	).toEqual({
		x: 0,
		y: 33,
		width: 1440,
		height: 752,
	});
	// Title bar above the top edge: pulled down.
	expect(
		keepOnScreen({ x: 100, y: -40, width: 800, height: 600 }, [screen]),
	).toEqual({
		x: 100,
		y: 0,
		width: 800,
		height: 600,
	});
	// Left on a monitor that was unplugged: brought to the one still there.
	expect(
		keepOnScreen({ x: 2000, y: 100, width: 800, height: 600 }, [screen]),
	).toEqual({ x: 640, y: 100, width: 800, height: 600 });
});
