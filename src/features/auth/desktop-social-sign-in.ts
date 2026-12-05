import { useSyncExternalStore } from "react";
import { desktopBridge } from "#/domain/desktop-bridge";
import type { DesktopSignInProvider } from "#/domain/desktop-sign-in";

/**
 * GitHub and Google sign-in in the desktop app: the person's real browser
 * does it (packages/desktop browser-sign-in.ts), then sends them back. The
 * sign-in card's provider buttons call this first; on the web it does
 * nothing and the web client signs in as usual.
 */
export type DesktopSignInState = {
	readonly starting: DesktopSignInProvider | null;
	readonly failed: boolean;
};

const IDLE: DesktopSignInState = { starting: null, failed: false };
let state = IDLE;
const listeners = new Set<() => void>();
function set(next: DesktopSignInState) {
	state = next;
	for (const listener of listeners) listener();
}

export const desktopSignInState = () => state;
export const resetDesktopSignIn = () => set(IDLE);

/** The same on the server and in the first client render (nothing started yet). */
export function useDesktopSignInState() {
	return useSyncExternalStore(
		(listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		desktopSignInState,
		() => IDLE,
	);
}

/** True when the desktop app took this sign-in; false means: sign in the web way. */
export function startDesktopSocialSignIn(
	provider: DesktopSignInProvider,
): boolean {
	const bridge = desktopBridge();
	if (!bridge) return false;
	if (bridge.signIn) {
		set({ starting: provider, failed: false });
		void bridge
			.signIn(provider)
			.catch(() => set({ starting: null, failed: true }));
		return true;
	}
	// An older app has no bridge call: the web sign-in page still works.
	if (window.location.pathname.startsWith("/auth/")) return false;
	window.location.assign("/auth/sign-in");
	return true;
}
