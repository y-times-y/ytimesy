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

/** What a window that does not fit keeps free around it (title bar, taskbar). */
const FIT_MARGIN = 0.92;

/**
 * The size to open at on this display. A window that does not fit is shrunk
 * to most of the work area (not all of it: some window managers add their
 * title bar outside the size asked for), so the title bar, which the window
 * is dragged by, is always on screen, on a small laptop screen too. Never
 * below the window's minimum.
 */
export function fitToWorkArea(
	state: WindowState,
	area: { readonly width: number; readonly height: number },
): Pick<WindowState, "width" | "height"> {
	const fit = (wanted: number, room: number, min: number) =>
		Math.max(min, wanted <= room ? wanted : Math.floor(room * FIT_MARGIN));
	return {
		width: fit(state.width, area.width, MIN.width),
		height: fit(state.height, area.height, MIN.height),
	};
}

type Area = {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
};

/**
 * Where a window must move so its title bar can be grabbed, or null when it
 * already can: the display nearest its centre, a window larger than that
 * display shrunk to fit (as at open), and its top edge and most of its width
 * pulled onto the work area. For any cause: a monitor unplugged or rescaled,
 * a saved place from another setup, or anything resizing the window past the
 * screen (an agent driving the app included).
 */
export function keepOnScreen(
	bounds: Area,
	areas: readonly Area[],
): Area | null {
	if (areas.length === 0) return null;
	const centre = {
		x: bounds.x + bounds.width / 2,
		y: bounds.y + bounds.height / 2,
	};
	const distance = (area: Area) =>
		Math.max(area.x - centre.x, 0, centre.x - (area.x + area.width)) +
		Math.max(area.y - centre.y, 0, centre.y - (area.y + area.height));
	const area = [...areas].sort((a, b) => distance(a) - distance(b))[0] as Area;
	const size = fitToWorkArea(
		{ width: bounds.width, height: bounds.height, maximized: false },
		area,
	);
	const shrunk = size.width !== bounds.width || size.height !== bounds.height;
	const x = shrunk
		? area.x + Math.round((area.width - size.width) / 2)
		: Math.min(Math.max(bounds.x, area.x), area.x + area.width - size.width);
	const y = shrunk
		? area.y + Math.round((area.height - size.height) / 2)
		: Math.min(
				Math.max(bounds.y, area.y),
				area.y + area.height - Math.min(size.height, 80),
			);
	const next = { x, y, width: size.width, height: size.height };
	return next.x === bounds.x &&
		next.y === bounds.y &&
		next.width === bounds.width &&
		next.height === bounds.height
		? null
		: next;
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
