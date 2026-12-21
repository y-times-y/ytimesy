import type { LocalChatsState } from "./desktop-bridge";

/**
 * Whether a chat on this computer can be believed to be working: the desktop
 * app's runner is what runs it. While the runner restarts or is not coming
 * back, a stale "running" note must not be drawn as Working.
 *
 * Nothing in a browser (no runner), before the app answers (the first paint
 * never changes), for a computer not paired, or for a chat that runs elsewhere.
 */
export type LocalConnection = "reconnecting" | "offline" | null;

export function localConnection(
	state: Pick<LocalChatsState, "paired" | "runner" | "restarting"> | null,
	onThisComputer: boolean,
): LocalConnection {
	if (!state || !onThisComputer || !state.paired) return null;
	if (state.runner !== "off") return null;
	return state.restarting ? "reconnecting" : "offline";
}

export const LOCAL_CONNECTION_LABEL = {
	reconnecting: "Reconnecting",
	offline: "Offline",
} as const;
