/**
 * The small panel over System Settings while the person allows computer use:
 * the helper app as a tile to drag into the list (permission-guide.html).
 * It follows the Settings window, sees when macOS has allowed the helper, goes
 * on to the second permission by itself, and leaves when Settings is closed.
 * Electron is injected, so its steps run in tests.
 */
import type { ComputerPermissions } from "../../../../src/domain/local-computer.ts";
import type { PermissionPane } from "./controller.ts";

export type Box = {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
};
export type GuideStep = "drag" | "allowed";
export type GuideView = {
	place(box: Box): void;
	/** Shown without taking the keyboard or the front from System Settings. */
	show(): void;
	hide(): void;
	say(pane: PermissionPane, step: GuideStep): void;
	close(): void;
};
export type GuideDeps = {
	readonly open: (size: { width: number; height: number }) => GuideView;
	/** System Settings' window on screen; null while there is none. */
	readonly settingsWindow: () => Promise<Box | null>;
	/** The screen area (without menu bar and Dock) a box is on. */
	readonly workArea: (near: Box) => Box;
	/** What macOS allows the helper right now. */
	readonly permissions: (
		pane: PermissionPane,
	) => Promise<ComputerPermissions | null>;
	readonly openPane: (pane: PermissionPane) => void;
	readonly done: () => void;
	readonly wait: (ms: number) => Promise<void>;
};

export const GUIDE_SIZE = { width: 404, height: 112 };
const GAP = 12;
const FOLLOW_MS = 400;
/** Permissions are read every this many looks at the window: reading starts the helper again. */
const READ_EVERY = 5;
/** How long Settings may take to open, and how long a closed one is waited for. */
const NO_WINDOW_LIMIT = 25;
const SAY_ALLOWED_MS = 900;
/** Ten minutes: a guide nobody finishes goes away. */
const LOOKS_LIMIT = 1_500;

/**
 * Next to the Settings window, so the list and its switches stay free: under
 * it, else beside it, else on its bottom left, away from the switches.
 */
export function guidePlace(settings: Box, area: Box): Box {
	const { width, height } = GUIDE_SIZE;
	const right = settings.x + settings.width;
	const bottom = settings.y + settings.height;
	const areaRight = area.x + area.width;
	const areaBottom = area.y + area.height;
	const [x, y] =
		bottom + GAP + height <= areaBottom
			? [right - width, bottom + GAP]
			: right + GAP + width <= areaRight
				? [right + GAP, bottom - height]
				: settings.x - GAP - width >= area.x
					? [settings.x - GAP - width, bottom - height]
					: [settings.x + GAP, bottom - GAP - height];
	const within = (value: number, from: number, to: number) =>
		Math.round(Math.max(from, Math.min(value, to)));
	return {
		x: within(x, area.x, areaRight - width),
		y: within(y, area.y, areaBottom - height),
		width,
		height,
	};
}

const allowed = (pane: PermissionPane, now: ComputerPermissions | null) =>
	pane === "accessibility"
		? now?.accessibility === true
		: now?.screenRecording === true;

export function createPermissionGuide(deps: GuideDeps) {
	/** The newest call owns the panel; an older one stops at its next look. */
	let run = 0;
	let view: GuideView | null = null;

	const end = () => {
		run++;
		view?.close();
		view = null;
	};

	async function guide(first: PermissionPane) {
		end();
		const mine = run;
		let pane = first;
		let missing = 0;
		deps.openPane(pane);
		for (let look = 0; look < LOOKS_LIMIT; look++) {
			const settings = await deps.settingsWindow().catch(() => null);
			if (mine !== run) return;
			if (settings) {
				missing = 0;
				if (!view) {
					view = deps.open(GUIDE_SIZE);
					view.say(pane, "drag");
				}
				view.place(guidePlace(settings, deps.workArea(settings)));
				view.show();
			} else {
				view?.hide();
				if (++missing >= NO_WINDOW_LIMIT) break;
			}
			if (settings && look % READ_EVERY === READ_EVERY - 1) {
				const now = await deps.permissions(pane).catch(() => null);
				if (mine !== run) return;
				if (allowed(pane, now)) {
					view?.say(pane, "allowed");
					deps.done();
					await deps.wait(SAY_ALLOWED_MS);
					if (mine !== run) return;
					const other = pane === "accessibility" ? "screen" : "accessibility";
					if (allowed(other, now)) break;
					pane = other;
					view?.say(pane, "drag");
					deps.openPane(pane);
				}
			}
			await deps.wait(FOLLOW_MS);
			if (mine !== run) return;
		}
		end();
	}
	return { guide, end };
}
export type PermissionGuide = ReturnType<typeof createPermissionGuide>;

/** Prints the frame of System Settings' largest window; macOS tells window frames without any permission. */
export const SETTINGS_WINDOW_SCRIPT = `ObjC.import("CoreGraphics");ObjC.import("AppKit");
const all=ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1|16,0)))||[];
const pids=ObjC.deepUnwrap($.NSRunningApplication.runningApplicationsWithBundleIdentifier("com.apple.systempreferences").valueForKey("processIdentifier"))||[];
const own=all.filter(w=>w.kCGWindowLayer===0&&pids.includes(w.kCGWindowOwnerPID)).map(w=>w.kCGWindowBounds).sort((a,b)=>b.Width*b.Height-a.Width*a.Height);
JSON.stringify(own[0]||null)`;

/** The frame the script printed; null for anything else. */
export function parseSettingsWindow(printed: string): Box | null {
	try {
		const { X, Y, Width, Height } = JSON.parse(printed) as Record<
			string,
			unknown
		>;
		const box = { x: X, y: Y, width: Width, height: Height };
		return Object.values(box).every((n) => Number.isFinite(n)) &&
			Number(Width) > 200 &&
			Number(Height) > 200
			? (box as Box)
			: null;
	} catch {
		return null;
	}
}
