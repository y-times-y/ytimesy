/** The window's size and place, kept between launches (userData/window-state.json). */
import fs from "node:fs";
import path from "node:path";

export type WindowState = {
	readonly x?: number;
	readonly y?: number;
	readonly width: number;
	readonly height: number;
	readonly maximized: boolean;
};

export const DEFAULT_WINDOW_STATE: WindowState = {
	width: 1360,
	height: 880,
	maximized: false,
};

const MIN = { width: 480, height: 400 };

/** A saved state, if it is sane; the default otherwise. */
export function parseWindowState(raw: string | null): WindowState {
	if (!raw) return DEFAULT_WINDOW_STATE;
	try {
		const value = JSON.parse(raw) as Partial<WindowState>;
		const width = Number(value.width);
		const height = Number(value.height);
		if (!(width >= MIN.width && height >= MIN.height))
			return DEFAULT_WINDOW_STATE;
		const position =
			Number.isFinite(value.x) && Number.isFinite(value.y)
				? { x: Number(value.x), y: Number(value.y) }
				: {};
		return {
			...position,
			width: Math.round(width),
			height: Math.round(height),
			maximized: value.maximized === true,
		};
	} catch {
		return DEFAULT_WINDOW_STATE;
	}
}

/**
 * Whether a saved position still shows the window's title bar on one of the
 * displays (a monitor may have been unplugged since).
 */
export function visibleOn(
	state: WindowState,
	displays: readonly {
		x: number;
		y: number;
		width: number;
		height: number;
	}[],
) {
	if (state.x === undefined || state.y === undefined) return false;
	const { x, y } = state;
	return displays.some(
		(area) =>
			x + 100 > area.x &&
			x < area.x + area.width - 100 &&
			y >= area.y &&
			y < area.y + area.height - 50,
	);
}

export function windowStateFile(userData: string) {
	return path.join(userData, "window-state.json");
}

export function readWindowState(userData: string) {
	try {
		return parseWindowState(fs.readFileSync(windowStateFile(userData), "utf8"));
	} catch {
		return DEFAULT_WINDOW_STATE;
	}
}

export function writeWindowState(userData: string, state: WindowState) {
	try {
		fs.mkdirSync(userData, { recursive: true });
		fs.writeFileSync(windowStateFile(userData), JSON.stringify(state));
	} catch {
		// Losing the window's place is no reason to fail closing it.
	}
}
