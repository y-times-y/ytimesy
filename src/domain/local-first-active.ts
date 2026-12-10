import { useSyncExternalStore } from "react";
import { desktopBridge, type LocalChatsReadBridge } from "./desktop-bridge";

/**
 * Whether this page may use the desktop app's local chat store. The app
 * decides (it asks the server whether the user is on the rollout, and opens
 * the store), never the page: the bridge's `chats` object is always there in
 * the app, and this module reflects the app's answer after hydration. Until
 * then, and in a browser, it is false, so the first client render equals the
 * server's and the cloud path is used until the store is ready.
 *
 * Features that need the local store (the session importer, local reads)
 * require `localFirstActive()` or `useLocalFirstActive()`.
 */
let active = false;
let only = false;
let watching = false;
const listeners = new Set<() => void>();

function set(next: boolean, localOnly = false) {
	// Local-only mode means something only while the store is in use.
	const nextOnly = next && localOnly;
	if (next === active && nextOnly === only) return;
	active = next;
	only = nextOnly;
	for (const listener of listeners) listener();
}

function watch() {
	if (watching) return;
	const chats = desktopBridge()?.chats;
	if (!chats) return;
	watching = true;
	// An older app exposes `chats` only when its store is on: no state to ask.
	if (!chats.state) return set(true);
	chats.onState?.((state) => set(state.active, state.localOnly === true));
	void chats.state().then(
		(state) => set(state.active, state.localOnly === true),
		() => undefined,
	);
}

/** The pure decision: the bridge's chats, only while the app says the store is in use. */
export function activeChats(
	chats: LocalChatsReadBridge | undefined,
	isActive: boolean,
): LocalChatsReadBridge | null {
	return chats && isActive ? chats : null;
}

/** True once the app says the local store is open for this user. Not for render: use the hook there. */
export function localFirstActive(): boolean {
	watch();
	return active;
}

/**
 * True while the app says local-only mode is on for this user (docs/design/local-only-chats.md):
 * this computer's chats and projects have no server record. Not for render: use the hook there.
 */
export function localOnlyActive(): boolean {
	watch();
	return only;
}

/** The app's local chat bridge while the store is in use, else null (read and send through the server). */
export function localChats(): LocalChatsReadBridge | null {
	return activeChats(desktopBridge()?.chats, localFirstActive());
}

/** Render-safe: false on the server and during hydration, then the app's answer. */
export function useLocalFirstActive(): boolean {
	return useSyncExternalStore(
		(listener) => {
			listeners.add(listener);
			watch();
			return () => {
				listeners.delete(listener);
			};
		},
		() => active,
		() => false,
	);
}

/** Render-safe local-only mode: false on the server and during hydration, then the app's answer. */
export function useLocalOnlyActive(): boolean {
	return useSyncExternalStore(
		(listener) => {
			listeners.add(listener);
			watch();
			return () => {
				listeners.delete(listener);
			};
		},
		() => only,
		() => false,
	);
}

/** Tests only: forget what the app said. */
export function resetLocalFirstActive() {
	active = false;
	only = false;
	watching = false;
	listeners.clear();
}

export const LOCAL_STORAGE_OFF_LINE =
	"Turn on local storage to continue sessions here.";
/** The same, where the line sits in onboarding and Settings (importing, not continuing). */
export const LOCAL_STORAGE_OFF_IMPORT_LINE =
	"Turn on local storage to import sessions here.";
export const LOCAL_STORAGE_OFF_WHY =
	"A session's history is saved only on this computer, never on ytimesy's servers. That needs local storage.";
