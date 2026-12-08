import { useCallback, useEffect, useState } from "react";
import { desktopBridge } from "#/domain/desktop-bridge";
import { useLocalFirstActive } from "#/domain/local-first-active";
import type { SessionSyncStatus } from "#/domain/session-sync-view";

/** While the window is visible, the app is asked to look this often (it decides whether to). */
const TICK_MS = 3 * 60_000;
/** After the first paint, when the browser is idle, or at the latest after this. */
const START_AFTER_MS = 4_000;

/**
 * Keeps this computer's coding sessions up to date by themselves: the desktop
 * app is nudged once at start (after first paint and when idle), when the
 * window comes back into focus, and every few minutes while the window is
 * visible. The app does the looking and decides whether to (consent, local
 * storage, power); this only says "now is a good moment". Nothing runs in a
 * browser, in an older app, or with local storage off. Mount once, in the
 * workspace.
 */
export function useSessionSyncNudges() {
	const active = useLocalFirstActive();
	useEffect(() => {
		const sessions = desktopBridge()?.local?.agentSessions;
		if (!active || !sessions?.syncNudge) return;
		const nudge = (trigger: "start" | "focus" | "tick") => {
			const visible = document.visibilityState === "visible";
			if (!visible) return;
			void sessions.syncNudge?.(trigger, visible).catch(() => undefined);
		};
		const idle = window.requestIdleCallback
			? window.requestIdleCallback(() => nudge("start"), {
					timeout: START_AFTER_MS,
				})
			: window.setTimeout(() => nudge("start"), START_AFTER_MS);
		const onVisible = () => {
			if (document.visibilityState === "visible") nudge("focus");
		};
		const onFocus = () => nudge("focus");
		document.addEventListener("visibilitychange", onVisible);
		window.addEventListener("focus", onFocus);
		const timer = window.setInterval(() => nudge("tick"), TICK_MS);
		return () => {
			if (window.cancelIdleCallback) window.cancelIdleCallback(idle);
			else window.clearTimeout(idle);
			document.removeEventListener("visibilitychange", onVisible);
			window.removeEventListener("focus", onFocus);
			window.clearInterval(timer);
		};
	}, [active]);
}

/**
 * The sync's status for Settings, kept live by the app's pushes, with the
 * person's on/off choice. Null where there is nothing to show (a browser, an
 * older app, local storage off, not read yet): the row stays out.
 */
export function useSessionSync(enabled: boolean) {
	const [status, setStatus] = useState<SessionSyncStatus | null>(null);
	useEffect(() => {
		const sessions = desktopBridge()?.local?.agentSessions;
		if (!enabled || !sessions?.syncStatus) return;
		let live = true;
		void sessions
			.syncStatus()
			.then((next) => live && setStatus(next))
			.catch(() => undefined);
		const stop = sessions.onSyncProgress?.((next) => {
			if (live) setStatus(next);
		});
		return () => {
			live = false;
			stop?.();
		};
	}, [enabled]);
	const set = useCallback((next: boolean) => {
		// Shown at once; the app's answer settles it.
		setStatus((current) => (current ? { ...current, enabled: next } : current));
		void desktopBridge()
			?.local?.agentSessions?.syncSet?.(next)
			.then(setStatus)
			.catch(() => undefined);
	}, []);
	return { status, set };
}
