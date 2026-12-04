/**
 * The Terminal tab for a chat that runs on a computer (the desktop app, on
 * that computer): a real shell in the chat's worktree, through the desktop
 * bridge (desktop-bridge.ts). The tab is in the server's HTML for every
 * computer chat and shown only where `html[data-desktop]` is set (the inline
 * head script, before the first paint), so nothing snaps in after hydration.
 */

/** The class that hides a tab outside the desktop app (src/styles.css). */
export const localTerminalTabHiddenOnWeb = "inspector-tab-desktop-only";

export const LOCAL_TERMINAL_MESSAGES = {
	elsewhere:
		"Open this chat in ytimesy on the computer it runs on to use its terminal.",
	update: "Update the ytimesy app to use the terminal.",
} as const;

export type LocalTerminalState = "waiting" | "ready" | "elsewhere" | "update";

export function localTerminalState(input: {
	/** The page hydrated (what only the browser knows is known). */
	hydrated: boolean;
	/** Where the chat runs is still being read. */
	placementPending: boolean;
	/** This window is the computer the chat runs on, and can read its folder. */
	hasLocal: boolean;
	/** The app has the Terminal bridge (apps before it do not). */
	hasTerminalBridge: boolean;
}): LocalTerminalState {
	if (!input.hydrated || input.placementPending) return "waiting";
	if (!input.hasLocal) return "elsewhere";
	if (!input.hasTerminalBridge) return "update";
	return "ready";
}
