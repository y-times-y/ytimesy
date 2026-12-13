/**
 * The built-in browser for another device of the person, over the web's
 * channel (src/domain/remote-channel.ts `browser.*`). Main process.
 *
 * Watching sends a picture of the chat's page each time it changes (taken
 * through the page's own DevTools protocol, so a page nobody shows here is
 * pictured too), with the page's size so a click lands where it was made.
 * Taking control is the panel's Take control: the agent's use of the page
 * stops; clicks, wheel turns, keys and text from that browser go to the page;
 * handing back, a revoke, losing Control browser or Stop here give it back.
 *
 * By the time a call is here the computer has decided it (the browser's
 * scopes, device-live-reads.ts); this file holds who holds which page.
 */
import type {
	BrowserInputEvent,
	BrowserLine,
} from "../../../../src/domain/remote-channel.ts";
import type { PageSurface } from "./page.ts";

type Viewer = { readonly id: string; readonly label: string };

/** How often a watched page is pictured (only a changed picture is sent). */
export const REMOTE_FRAME_MS = 250;
/** A quiet watch says it is alive this often (under the hub's 60 s between frames). */
export const REMOTE_BROWSER_PING_MS = 20_000;
/** A watch ends after about this much; the page opens it again (under the hub's 4 MB per response). */
export const REMOTE_BROWSER_STREAM_BYTES = 3 * 1024 * 1024;

/** The longest the app's own capture may take before the DevTools picture stands in. */
const CAPTURE_MS = 2_000;

/** A promise's value, or null when it fails or takes longer than `ms`. */
function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
	return new Promise((resolve) => {
		const timer = setTimeout(() => resolve(null), ms);
		promise.then(
			(value) => {
				clearTimeout(timer);
				resolve(value);
			},
			() => {
				clearTimeout(timer);
				resolve(null);
			},
		);
	});
}

/** Keys a page sees as keys (with their Windows key codes, which Chromium wants). */
const KEY_CODES: Record<string, number> = {
	Backspace: 8,
	Tab: 9,
	Enter: 13,
	Escape: 27,
	" ": 32,
	PageUp: 33,
	PageDown: 34,
	End: 35,
	Home: 36,
	ArrowLeft: 37,
	ArrowUp: 38,
	ArrowRight: 39,
	ArrowDown: 40,
	Delete: 46,
};

function modifiers(event: Extract<BrowserInputEvent, { type: "key" }>) {
	return (
		(event.alt ? 1 : 0) |
		(event.ctrl ? 2 : 0) |
		(event.meta ? 4 : 0) |
		(event.shift ? 8 : 0)
	);
}

/** One person's action as the page's DevTools protocol takes it. */
async function dispatch(page: PageSurface, event: BrowserInputEvent) {
	switch (event.type) {
		case "click":
			for (const type of ["mousePressed", "mouseReleased"])
				await page.cdp("Input.dispatchMouseEvent", {
					type,
					x: event.x,
					y: event.y,
					button: "left",
					clickCount: 1,
				});
			return;
		case "scroll":
			await page.cdp("Input.dispatchMouseEvent", {
				type: "mouseWheel",
				x: event.x,
				y: event.y,
				deltaX: event.dx,
				deltaY: event.dy,
			});
			return;
		case "text":
			await page.cdp("Input.insertText", { text: event.text });
			return;
		case "key": {
			const code =
				KEY_CODES[event.key] ??
				(event.key.length === 1 ? event.key.toUpperCase().charCodeAt(0) : 0);
			const text =
				event.key === "Enter"
					? "\r"
					: event.key.length === 1 && !event.ctrl && !event.meta
						? event.key
						: undefined;
			const base = {
				key: event.key,
				windowsVirtualKeyCode: code,
				modifiers: modifiers(event),
			};
			await page.cdp("Input.dispatchKeyEvent", {
				type: text ? "keyDown" : "rawKeyDown",
				...base,
				...(text ? { text } : {}),
			});
			await page.cdp("Input.dispatchKeyEvent", { type: "keyUp", ...base });
			return;
		}
	}
}

export type RemoteBrowserSession = {
	readonly viewerId: string;
	readonly label: string;
	readonly chatId: string;
};

export function createRemoteBrowser(deps: {
	/** The chat's page, when it has one. */
	page(chatId: string): PageSurface | null;
	/** The chat's page, made when it has none (a browser that took control goes somewhere). */
	ensurePage(chatId: string): PageSurface;
	/** Goes to an address with the panel's own checks (throws its reason). */
	navigate(chatId: string, url: string): Promise<void>;
	/** The panel's Take control and Hand back. */
	takeControl(chatId: string): void;
	handBack(chatId: string): void;
	/**
	 * A fresh picture of the page (the app's own capture, which paints a page
	 * nobody shows here; the DevTools protocol's can repeat the last frame of
	 * a hidden page). Absent: the DevTools protocol's.
	 */
	capture?(
		chatId: string,
	): Promise<{ data: string; width: number; height: number } | null>;
	intervalMs?: number;
	pingMs?: number;
	streamMaxBytes?: number;
	now?: () => number;
}) {
	const intervalMs = deps.intervalMs ?? REMOTE_FRAME_MS;
	const pingMs = deps.pingMs ?? REMOTE_BROWSER_PING_MS;
	const streamMax = deps.streamMaxBytes ?? REMOTE_BROWSER_STREAM_BYTES;
	const now = deps.now ?? Date.now;
	/** chat id -> the browser holding its page. */
	const held = new Map<string, Viewer>();
	const listeners = new Set<() => void>();
	const changed = () => {
		for (const listener of listeners) {
			try {
				listener();
			} catch {
				// One listener's failure never hides a change from the others.
			}
		}
	};
	const release = (chatId: string) => {
		if (!held.delete(chatId)) return;
		deps.handBack(chatId);
		changed();
	};
	const holds = (viewerId: string, chatId: string) =>
		held.get(chatId)?.id === viewerId;

	const pause = (ms: number, signal: AbortSignal) =>
		new Promise<void>((resolve) => {
			const timer = setTimeout(done, ms);
			function done() {
				clearTimeout(timer);
				signal.removeEventListener("abort", done);
				resolve();
			}
			signal.addEventListener("abort", done, { once: true });
		});

	/**
	 * The page's view now, in its CSS pixels at scale 1 (a point on the
	 * picture is the point a click takes). The clip makes Chromium paint a
	 * fresh frame of a page nobody shows here, as the agent's screenshots do.
	 */
	async function picture(page: PageSurface) {
		const metrics = await page
			.cdp<{
				cssVisualViewport?: {
					clientWidth?: number;
					clientHeight?: number;
					pageX?: number;
					pageY?: number;
				};
			}>("Page.getLayoutMetrics")
			.catch(() => ({}) as never);
		const view = metrics.cssVisualViewport;
		const width = Math.round(view?.clientWidth ?? 0);
		const height = Math.round(view?.clientHeight ?? 0);
		const shot = await page.cdp<{ data?: string }>("Page.captureScreenshot", {
			format: "jpeg",
			quality: 60,
			optimizeForSpeed: true,
			...(width && height
				? {
						clip: {
							x: view?.pageX ?? 0,
							y: view?.pageY ?? 0,
							width,
							height,
							scale: 1,
						},
					}
				: {}),
		});
		const data = typeof shot.data === "string" && shot.data ? shot.data : null;
		return data ? { data, width, height } : null;
	}

	return {
		/** Pictures of the chat's page as it changes, until the stream ends. */
		async watch(
			open: { viewer: Viewer; chatId: string },
			stream: {
				signal: AbortSignal;
				emit: (
					line: BrowserLine,
				) => Promise<"ok" | "cancelled" | "slow-viewer">;
			},
		): Promise<void> {
			const { signal, emit } = stream;
			let last: string | null = null;
			let sent = 0;
			let quietSince = Date.now();
			while (!signal.aborted) {
				const page = deps.page(open.chatId);
				let line: BrowserLine | null = null;
				if (!page) {
					if (last !== "") line = { kind: "empty" };
					last = "";
				} else {
					try {
						// The app's capture, bounded: one that hangs or has no picture
						// (a page not painted yet) gives way to the DevTools picture.
						const captured = deps.capture
							? await within(deps.capture(open.chatId), CAPTURE_MS)
							: null;
						const shot = captured ?? (await picture(page));
						if (shot && shot.data !== last) {
							line = {
								kind: "frame",
								at: now(),
								mime: "image/jpeg",
								data: shot.data,
								width: shot.width,
								height: shot.height,
								url: page.url(),
								title: page.title(),
							};
							last = shot.data;
						}
					} catch {
						// The page is closing or busy: try again on the next beat.
					}
				}
				if (signal.aborted) return;
				if (!line && Date.now() - quietSince >= pingMs) line = { kind: "ping" };
				if (line) {
					if ((await emit(line)) !== "ok") return;
					quietSince = Date.now();
					sent += line.kind === "frame" ? line.data.length + 200 : 20;
					if (sent >= streamMax) return;
				}
				await pause(intervalMs, signal);
			}
		},
		/** Take control of the chat's page (on) or hand it back (off). */
		async control(viewer: Viewer, chatId: string, on: boolean) {
			if (!on) {
				if (holds(viewer.id, chatId)) release(chatId);
				return true;
			}
			deps.ensurePage(chatId);
			held.set(chatId, { id: viewer.id, label: viewer.label });
			deps.takeControl(chatId);
			changed();
			return true;
		},
		/** A person's clicks and keys, for the browser that holds the page only. */
		async input(
			viewerId: string,
			chatId: string,
			events: readonly BrowserInputEvent[],
		) {
			if (!holds(viewerId, chatId)) return false;
			const page = deps.page(chatId);
			if (!page) return false;
			for (const event of events) await dispatch(page, event);
			return true;
		},
		async navigate(viewerId: string, chatId: string, url: string) {
			if (!holds(viewerId, chatId)) return false;
			await deps.navigate(chatId, url);
			return true;
		},
		/** A browser was revoked or lost Control browser here: its pages go back. */
		closeViewer(viewerId: string) {
			let count = 0;
			for (const [chatId, viewer] of [...held])
				if (viewer.id === viewerId) {
					release(chatId);
					count++;
				}
			return count;
		},
		/** Stop on the computer, or the app quits. */
		closeAll() {
			for (const chatId of [...held.keys()]) release(chatId);
		},
		live(): RemoteBrowserSession[] {
			return [...held].map(([chatId, viewer]) => ({
				viewerId: viewer.id,
				label: viewer.label,
				chatId,
			}));
		},
		onChange(listener: () => void) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
}

export type RemoteBrowser = ReturnType<typeof createRemoteBrowser>;
