import { expect, it } from "vitest";
import {
	DEFAULT_WINDOW_STATE,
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
