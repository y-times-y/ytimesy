import { useSyncExternalStore } from "react";
import {
	NO_SURFACE_SLOTS,
	type SurfaceSlots,
} from "#/domain/mod-surface-registry";

/**
 * The API 2 surfaces of the running mods, published once by the host
 * (ModSurfacesHost) so the many places that read them (every reply, every
 * thread row) subscribe to one value instead of loading the mods again each.
 * Empty on the server, while loading, in safe mode and with the flag off.
 */
let slots: SurfaceSlots = NO_SURFACE_SLOTS;
const listeners = new Set<() => void>();

export const surfaceSlotsStore = {
	get: () => slots,
	set(next: SurfaceSlots) {
		if (next === slots) return;
		slots = next;
		for (const listener of listeners) listener();
	},
	subscribe(listener: () => void) {
		listeners.add(listener);
		return () => {
			listeners.delete(listener);
		};
	},
};

export function useSurfaceSlots(): SurfaceSlots {
	return useSyncExternalStore(
		surfaceSlotsStore.subscribe,
		surfaceSlotsStore.get,
		() => NO_SURFACE_SLOTS,
	);
}

/** A small keyed store with a hook, for state the surfaces' calls set (badges, overlays). */
export function keyedStore<T>(empty: T) {
	const values = new Map<string, T>();
	const listeners = new Set<() => void>();
	let version = 0;
	const notify = () => {
		version++;
		for (const listener of listeners) listener();
	};
	const subscribe = (listener: () => void) => {
		listeners.add(listener);
		return () => {
			listeners.delete(listener);
		};
	};
	return {
		get: (key: string) => values.get(key) ?? empty,
		set(key: string, value: T) {
			if (values.get(key) === value) return;
			if (value === empty) values.delete(key);
			else values.set(key, value);
			notify();
		},
		entries: () => [...values.entries()],
		clear() {
			if (!values.size) return;
			values.clear();
			notify();
		},
		useValue(key: string): T {
			useSyncExternalStore(
				subscribe,
				() => version,
				() => 0,
			);
			return values.get(key) ?? empty;
		},
		useVersion() {
			return useSyncExternalStore(
				subscribe,
				() => version,
				() => 0,
			);
		},
	};
}
