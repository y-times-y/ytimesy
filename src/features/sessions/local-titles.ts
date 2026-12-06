import { useEffect, useRef, useState } from "react";
import type { LocalChatListEntry } from "#/domain/local-chat-reads";
import { localChats, useLocalFirstActive } from "#/domain/local-first-active";
import { noteLocalChatProjects, readLocalChatEntries } from "./session-source";

/** How often the desktop app asks its store for its chat list. */
const TITLES_EVERY_MS = 5_000;

/**
 * This computer's own chat list (the desktop app with the local store), or
 * null: in a browser, in an app without the store, and on the first render
 * (the server's first paint is never changed by client-only state). The
 * sidebar takes its titles and, where the server's list is out of reach or
 * behind, its rows from it.
 */
export function useLocalChatEntries(): readonly LocalChatListEntry[] | null {
	const [entries, setEntries] = useState<readonly LocalChatListEntry[] | null>(
		null,
	);
	const active = useLocalFirstActive();
	useEffect(() => {
		if (!active || !localChats()) return;
		let live = true;
		const read = () =>
			void readLocalChatEntries()
				.then((next) => {
					if (live && next) setEntries(next);
				})
				.catch(() => undefined);
		read();
		const timer = setInterval(read, TITLES_EVERY_MS);
		return () => {
			live = false;
			clearInterval(timer);
		};
	}, [active]);
	return active ? entries : null;
}

/**
 * Tells the store which project the server lists each of its chats under (once
 * per change), so the sidebar can list them when the server's list is out of
 * reach. Only in the desktop app with the local store.
 */
export function useNoteLocalChatProjects(
	lists: readonly { projectId: string; chatIds: readonly string[] }[],
) {
	const key = lists
		.map((list) => `${list.projectId}:${list.chatIds.join(",")}`)
		.join("|");
	// The effect reads the lists through a ref: `key` changes exactly when they do.
	const latest = useRef(lists);
	latest.current = lists;
	const active = useLocalFirstActive();
	useEffect(() => {
		if (!key || !active || !localChats()) return;
		for (const list of latest.current)
			if (list.chatIds.length)
				noteLocalChatProjects(list.projectId, list.chatIds);
	}, [key, active]);
}

/** This computer's titles by chat id (the sidebar shows one where the server holds a neutral label). */
export function localChatTitles(
	entries: readonly LocalChatListEntry[] | null,
): ReadonlyMap<string, string> | null {
	if (!entries) return null;
	const titles = new Map<string, string>();
	for (const entry of entries)
		if (entry.title) titles.set(entry.id, entry.title);
	return titles;
}
