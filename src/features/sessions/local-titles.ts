import { useEffect, useState } from "react";
import { desktopBridge } from "#/domain/desktop-bridge";
import { readLocalChatTitles } from "./session-source";

/** How often the desktop app asks its store for chat titles. */
const TITLES_EVERY_MS = 5_000;

/**
 * This computer's titles by chat id, or null: in a browser, in an app
 * without the store, and on the first render (the server's first paint is
 * never changed by client-only state).
 */
export function useLocalChatTitles(): ReadonlyMap<string, string> | null {
	const [titles, setTitles] = useState<ReadonlyMap<string, string> | null>(
		null,
	);
	useEffect(() => {
		if (!desktopBridge()?.chats) return;
		let live = true;
		const read = () =>
			void readLocalChatTitles()
				.then((next) => {
					if (live && next) setTitles(next);
				})
				.catch(() => undefined);
		read();
		const timer = setInterval(read, TITLES_EVERY_MS);
		return () => {
			live = false;
			clearInterval(timer);
		};
	}, []);
	return titles;
}
