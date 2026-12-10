import type { QueryClient } from "@tanstack/react-query";
import { desktopBridge } from "#/domain/desktop-bridge";
import { agentSessionsQuery } from "./use-session-scan";

/**
 * Whether the quiet, nobody-asked-yet read of the sessions may run now: never in
 * a hidden window, and not on battery power (the same care as the automatic
 * sync). A person's own move toward the dialog (hover, focus) always may.
 */
export function idleWarmAllowed(input: {
	readonly visible: boolean;
	/** `null`: the machine does not say. */
	readonly charging: boolean | null;
}) {
	return input.visible && input.charging !== false;
}

/** Loads the dialog's code (it is a separate chunk) ahead of the click. */
export function preloadSessionDialogCode() {
	void import("./continue-agent-session-dialog").catch(() => undefined);
}

/** Brings the dialog's code and the sessions list in before the dialog is opened. Cheap when both are fresh. */
export function warmSessionDialog(queryClient: QueryClient, active: boolean) {
	if (!active || !desktopBridge()?.local?.agentSessions) return;
	preloadSessionDialogCode();
	void queryClient.prefetchQuery(agentSessionsQuery(true));
}

type Battery = { readonly charging: boolean };

/** One quiet warm when the page is idle (the composer of a new chat), within `idleWarmAllowed`. Returns the cancel. */
export function warmSessionDialogWhenIdle(
	queryClient: QueryClient,
	active: boolean,
) {
	if (!active || typeof window === "undefined") return () => undefined;
	let cancelled = false;
	const run = async () => {
		if (cancelled) return;
		// The code is a small file: always fetched. The read of the machine waits for the rules below.
		preloadSessionDialogCode();
		let charging: boolean | null = null;
		try {
			const battery = await (
				navigator as Navigator & { getBattery?: () => Promise<Battery> }
			).getBattery?.();
			charging = battery ? battery.charging : null;
		} catch {
			charging = null;
		}
		if (
			cancelled ||
			!idleWarmAllowed({
				visible: document.visibilityState === "visible",
				charging,
			})
		)
			return;
		warmSessionDialog(queryClient, true);
	};
	const hasIdle = typeof window.requestIdleCallback === "function";
	const idle = hasIdle
		? window.requestIdleCallback(() => void run(), { timeout: 5000 })
		: window.setTimeout(() => void run(), 1500);
	return () => {
		cancelled = true;
		if (hasIdle) window.cancelIdleCallback(idle);
		else window.clearTimeout(idle);
	};
}
