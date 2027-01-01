import { useEffect, useState } from "react";
import { desktopBridge, type LocalChatsState } from "#/domain/desktop-bridge";
import { useHydrating } from "../app/first-paint";

/** What the app last answered, to any part of the page. */
let lastState: LocalChatsState | null = null;

/**
 * This computer's local-chat state, from the desktop app (null in a browser,
 * in an older app, and before it answers). Read after mount: everything it
 * drives (local models, the folder chip) shows only after an interaction or
 * in client-only menus, so the first paint never depends on it.
 *
 * A part mounted later starts from the app's last answer: a side chat's message
 * box that began without it took this computer for someone else's, dropped
 * Main's model for another (a paid key's) and refused what was sent.
 */
export function useLocalChats(): LocalChatsState | null {
	const hydrating = useHydrating();
	const [state, setState] = useState<LocalChatsState | null>(() =>
		hydrating ? null : lastState,
	);
	useEffect(() => {
		const local = desktopBridge()?.local;
		if (!local) return;
		let live = true;
		const answered = (next: LocalChatsState) => {
			if (!live) return;
			lastState = next;
			setState(next);
		};
		local.status().then(answered, () => undefined);
		const off = local.onStatus(answered);
		return () => {
			live = false;
			off();
		};
	}, []);
	return state;
}

/** Whether local chats can start on this computer: paired, with a key. */
export function localChatsReady(state: LocalChatsState | null) {
	return Boolean(state?.paired && state.providers.length > 0);
}
