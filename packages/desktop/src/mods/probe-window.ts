import { BrowserWindow, type Session, type WebContents } from "electron";
import { PRELOAD_ARGUMENT } from "../channels.ts";
import type { SelfCheckPage } from "./self-check-guard.ts";

/**
 * The hidden probe window. The Customize agent's checks and looks render the
 * app page with the pending change here, never in the person's own window:
 * nothing in the visible window moves, flashes, reloads or changes size
 * because of a check.
 *
 * It is inert by construction:
 * - never shown, never focused, no Dock or taskbar entry, not in the Window menu;
 * - an in-memory session of its own (only the sign-in cookies are copied), so
 *   it shares no storage with the visible window and saves nothing to it;
 * - the same preload with the probe flag, whose bridge only reads the mods
 *   folder (probe-ipc.ts); the main process refuses everything else again;
 * - the page itself runs in probe mode (`?probe=1`: no live connection, no
 *   upload, no analytics, mod frames can ask for nothing);
 * - no pop-ups, no navigation away, no permissions (so no notifications), muted.
 * It starts no mod main code or plugin: those belong to the main process,
 * which starts them once.
 */

const probeContents = new Set<number>();

/** A page of a probe window (the main process never treats it as the person's window). */
export function isProbeContents(contents: WebContents) {
	return probeContents.has(contents.id);
}

export function isProbeWindow(window: BrowserWindow) {
	return !window.isDestroyed() && isProbeContents(window.webContents);
}

/** The visible window's address, as a probe address. */
export function probeAddress(address: string) {
	const url = new URL(address);
	url.searchParams.set("probe", "1");
	url.hash = "";
	return url.toString();
}

/**
 * Windows that are closing. Destroying a window rejects its page's pending
 * scripts from inside the page's destructor, where `isDestroyed()` still says
 * false: work that then takes a picture (`capturePage`) crashes the whole app
 * on macOS. So the work asks here, and this is set before anything is torn down.
 */
const closing = new WeakSet<BrowserWindow>();

/** The probe window is going away or gone: nothing may be asked of it or its page. */
export function isProbeClosing(window: BrowserWindow) {
	return closing.has(window) || window.isDestroyed();
}

function destroyProbe(window: BrowserWindow) {
	if (window.isDestroyed()) return;
	closing.add(window);
	window.destroy();
}

export type ProbeOpen = {
	readonly appOrigin: string;
	readonly appVersion: string;
	readonly preload: string;
	/** The address the visible window shows (the probe renders the same page). */
	readonly address: string;
	/** The visible window's content size: the probe is laid out the same. */
	readonly size: { readonly width: number; readonly height: number };
	/** The session holding the sign-in (the visible window's). */
	readonly signedIn: Session;
};

/** Opens the probe window and waits until its page has loaded. */
export async function openProbeWindow(
	input: ProbeOpen,
): Promise<BrowserWindow> {
	const window = new BrowserWindow({
		show: false,
		frame: false,
		width: input.size.width,
		height: input.size.height,
		useContentSize: true,
		skipTaskbar: true,
		focusable: false,
		fullscreenable: false,
		minimizable: false,
		resizable: true,
		paintWhenInitiallyHidden: true,
		webPreferences: {
			preload: input.preload,
			contextIsolation: true,
			sandbox: true,
			nodeIntegration: false,
			webSecurity: true,
			spellcheck: false,
			backgroundThrottling: false,
			// An in-memory partition: nothing is shared with the person's window but what is copied below.
			partition: `probe-${Math.random().toString(36).slice(2)}`,
			additionalArguments: [
				`--${PRELOAD_ARGUMENT.appOrigin}=${input.appOrigin}`,
				`--${PRELOAD_ARGUMENT.appVersion}=${input.appVersion}`,
				`--${PRELOAD_ARGUMENT.probe}`,
			],
		},
	});
	const contents = window.webContents;
	probeContents.add(contents.id);
	const id = contents.id;
	window.once("closed", () => probeContents.delete(id));
	// Closed by something else (the app quitting closes every window).
	window.once("close", () => closing.add(window));
	// Whatever asks to show it, it stays hidden.
	window.on("show", () => window.hide());
	contents.setAudioMuted(true);
	contents.setWindowOpenHandler(() => ({ action: "deny" }));
	contents.on("will-navigate", (event) => event.preventDefault());
	contents.session.setPermissionRequestHandler((_c, _p, answer) =>
		answer(false),
	);
	contents.session.setPermissionCheckHandler(() => false);
	try {
		const cookies = await input.signedIn.cookies.get({ url: input.appOrigin });
		for (const cookie of cookies)
			await contents.session.cookies
				.set({
					url: input.appOrigin,
					name: cookie.name,
					value: cookie.value,
					path: cookie.path ?? "/",
					secure: cookie.secure ?? false,
					httpOnly: cookie.httpOnly ?? false,
					...(cookie.expirationDate !== undefined
						? { expirationDate: cookie.expirationDate }
						: {}),
					...(cookie.sameSite ? { sameSite: cookie.sameSite } : {}),
				})
				.catch(() => undefined);
		await new Promise<void>((resolve, reject) => {
			contents.once("did-finish-load", () => resolve());
			contents.once("did-fail-load", (_event, _code, description) =>
				reject(new Error(`The preview window did not load: ${description}`)),
			);
			void contents.loadURL(probeAddress(input.address));
		});
	} catch (error) {
		destroyProbe(window);
		throw error;
	}
	return window;
}

const READY_MS = 20_000;
/** The probe is closed this long after its last use (a turn that ends also closes it). */
const IDLE_MS = 60_000;

/**
 * One probe window per Customize turn: opened by the first check or look,
 * reused by the next ones, closed when the turn ends (or after a quiet
 * minute, or when the app quits). The page it returns is the self-check's.
 */
export function createProbeHost(input: {
	/** Opens a probe window now, or null when the app's window is not open. */
	readonly open: () => Promise<BrowserWindow | null>;
	/** The self-check's page on a probe window (self-check-page.ts). */
	readonly pageOn: (window: BrowserWindow) => SelfCheckPage;
	/** Called when the window has loaded: waits for the page to show the folder. */
	readonly ready: (window: BrowserWindow) => Promise<void>;
	readonly idleMs?: number;
}) {
	let opened: Promise<{
		window: BrowserWindow;
		page: SelfCheckPage;
	} | null> | null = null;
	let idle: NodeJS.Timeout | undefined;
	const close = () => {
		clearTimeout(idle);
		const was = opened;
		opened = null;
		void was?.then((probe) => {
			if (probe) destroyProbe(probe.window);
		});
	};
	const touch = () => {
		clearTimeout(idle);
		idle = setTimeout(close, input.idleMs ?? IDLE_MS);
		idle.unref?.();
	};
	const get = () => {
		opened ??= input
			.open()
			.then(async (window) => {
				if (!window) return null;
				await Promise.race([
					input.ready(window),
					new Promise<void>((_, reject) =>
						setTimeout(
							() => reject(new Error("The preview window did not get ready.")),
							READY_MS,
						).unref?.(),
					),
				]);
				return { window, page: input.pageOn(window) };
			})
			.catch((error) => {
				opened = null;
				throw error;
			});
		touch();
		return opened;
	};
	const use = async <T>(
		work: (page: SelfCheckPage) => Promise<T>,
	): Promise<T> => {
		const probe = await get();
		if (!probe) throw new Error("The app's window is not open.");
		try {
			return await work(probe.page);
		} finally {
			touch();
		}
	};
	const page: SelfCheckPage = {
		begin: () => use((p) => p.begin()),
		check: (before, options) => use((p) => p.check(before, options)),
		capture: () => use((p) => p.capture()),
		inspect: (request, screen) => use((p) => p.inspect(request, screen)),
		show: (screen) => use((p) => p.show(screen)),
		preview: (before) => use((p) => p.preview(before)),
		release: close,
	};
	return { page, close, isOpen: () => opened !== null };
}

export { READY_MS as PROBE_READY_MS };
