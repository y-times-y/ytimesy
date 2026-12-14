import { useSyncExternalStore } from "react";
import type { AccountCustomizations } from "#/domain/account-customizations";
import type { ModsSnapshot, SafeModeState } from "#/domain/mods-bridge";
import { SAFE_MODE_PARAM, WEB_SAFE_MODE_KEY } from "./user-styles";

/**
 * What the page knows about the person's customizations: the desktop app's
 * folder (in the app) or the account's copy (on the web), and whether safe
 * mode has them off. The host (customizations-host.tsx) fills it; the
 * Settings page and the slots read it.
 */
export type CustomizationsView =
	| { readonly source: "loading" }
	| {
			readonly source: "desktop";
			readonly snapshot: ModsSnapshot;
	  }
	| {
			readonly source: "account";
			readonly account: AccountCustomizations;
			readonly safeMode: SafeModeState;
	  };

let view: CustomizationsView = { source: "loading" };
const listeners = new Set<() => void>();

export const customizationsStore = {
	get: () => view,
	set(next: CustomizationsView) {
		view = next;
		for (const listener of listeners) listener();
	},
	subscribe(listener: () => void) {
		listeners.add(listener);
		return () => listeners.delete(listener);
	},
};

const LOADING: CustomizationsView = { source: "loading" };
export function useCustomizations(): CustomizationsView {
	return useSyncExternalStore(
		customizationsStore.subscribe,
		customizationsStore.get,
		() => LOADING,
	);
}

/** The web's own safe mode: this browser's switch, or `?safe-mode=1` for one load. */
export function webSafeMode(): SafeModeState {
	try {
		if (
			new URLSearchParams(window.location.search).get(SAFE_MODE_PARAM) === "1"
		)
			return { on: true, reason: "flag" };
		if (window.localStorage.getItem(WEB_SAFE_MODE_KEY) === "1")
			return { on: true, reason: "settings" };
	} catch {
		// no storage: off
	}
	return { on: false, reason: null };
}

export function setWebSafeMode(on: boolean) {
	try {
		if (on) window.localStorage.setItem(WEB_SAFE_MODE_KEY, "1");
		else window.localStorage.removeItem(WEB_SAFE_MODE_KEY);
	} catch {
		// no storage: this load only
	}
}

/** Whether customizations are off right now, wherever they come from. */
export function safeModeOf(current: CustomizationsView): SafeModeState {
	if (current.source === "desktop") return current.snapshot.safeMode;
	if (current.source === "account") return current.safeMode;
	return { on: false, reason: null };
}
