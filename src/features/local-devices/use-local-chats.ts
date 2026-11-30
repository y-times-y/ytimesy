import { useEffect, useState } from "react";
import { desktopBridge, type LocalChatsState } from "#/domain/desktop-bridge";

/**
 * This computer's local-chat state, from the desktop app (null in a browser,
 * in an older app, and before it answers). Read after mount: everything it
 * drives (local models, the folder chip) shows only after an interaction or
 * in client-only menus, so the first paint never depends on it.
 */
export function useLocalChats(): LocalChatsState | null {
	const [state, setState] = useState<LocalChatsState | null>(null);
	useEffect(() => {
		const local = desktopBridge()?.local;
		if (!local) return;
		let live = true;
		local.status().then(
			(next) => {
				if (live) setState(next);
			},
			() => undefined,
		);
		const off = local.onStatus((next) => {
			if (live) setState(next);
		});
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
