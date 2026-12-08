import { useServerFn } from "@tanstack/react-start";
import { useSyncExternalStore } from "react";
import { desktopBridge } from "#/domain/desktop-bridge";
import type { MemoryDreamStatus } from "#/domain/memory-dream-schedule";
import type { MemoryEdit } from "#/domain/memory-edit";
import {
	clearMemoryFn,
	editMemoryFn,
	type MemoryOverview,
	readMemoryDreamsFn,
	readMemoryFn,
	readMemoryGraphFn,
	readMemoryHistoryFn,
	readMemoryModeFn,
	saveMemoryModeFn,
} from "./memory.fn";

/**
 * Which memory a page shows. In the desktop app the notes of chats on this
 * computer are plain files in the app's folder (the same format and the same
 * page as the cloud's); chats in the cloud use the cloud's. The web app has
 * only the cloud's. The choice is kept in this window's storage and defaults
 * to this computer on the desktop.
 */
export type MemorySource = "local" | "cloud";

export const MEMORY_SOURCE_KEY = "yt.memory.source";
const listeners = new Set<() => void>();

export function localMemoryBridge() {
	return desktopBridge()?.local?.memory ?? null;
}

export function readMemorySource(): MemorySource {
	if (!localMemoryBridge()) return "cloud";
	try {
		return window.localStorage.getItem(MEMORY_SOURCE_KEY) === "cloud"
			? "cloud"
			: "local";
	} catch {
		return "local";
	}
}

export function saveMemorySource(source: MemorySource) {
	try {
		window.localStorage.setItem(MEMORY_SOURCE_KEY, source);
	} catch {
		// No storage: the page opens on this computer's memory next time.
	}
	for (const listener of listeners) listener();
}

/** The memory a page shows, and a setter that updates every page showing it. */
export function useMemorySource(): readonly [
	MemorySource,
	(source: MemorySource) => void,
] {
	const source = useSyncExternalStore(
		(listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		readMemorySource,
		() => "cloud" as const,
	);
	return [source, saveMemorySource] as const;
}

/** Query keys: the cloud's stay what they were; this computer's sit under them so one invalidation reaches both. */
export const memoryKey = (source: MemorySource) =>
	source === "local" ? ["memory", "local"] : ["memory"];
export const memoryModeKey = (source: MemorySource) =>
	source === "local" ? ["memory-mode", "local"] : ["memory-mode"];

type Mode = Awaited<ReturnType<typeof readMemoryModeFn>>;

/** What a Memory page calls, the same shape for either memory (the cloud's server functions or this computer's app). */
export type MemoryApi = {
	readMemory(): Promise<MemoryOverview>;
	readDreams(): Promise<MemoryDreamStatus | null>;
	readGraph(): Promise<{ titles: Record<string, string> }>;
	readHistory(input: {
		data: { path: string };
	}): Promise<
		{ hash: string; message: string; committedAt: number; patch: string }[]
	>;
	editMemory(input: {
		data: MemoryEdit;
	}): Promise<
		| { ok: true; added?: { path: string; line: number; text: string } }
		| { ok: false; error: string }
	>;
	clearMemory(input: { data: Record<string, never> }): Promise<unknown>;
	readMode(): Promise<Mode>;
	saveMode(input: {
		data: { mode: "off" | "spec" | "full" };
	}): Promise<unknown>;
};

export function localMemoryApi(
	bridge: NonNullable<ReturnType<typeof localMemoryBridge>>,
): MemoryApi {
	return {
		readMemory: async () => {
			const read = await bridge.read();
			return {
				available: true,
				mode: read.enabled ? "spec" : "off",
				files: read.files,
			};
		},
		// Dreaming is not part of memory on this computer yet.
		readDreams: async () => null,
		readGraph: async () => ({ titles: {} }),
		readHistory: ({ data }) => bridge.history(data.path),
		editMemory: ({ data }) => bridge.edit(data),
		clearMemory: () => bridge.clear(),
		readMode: async () => ({
			available: true,
			mode: (await bridge.read()).enabled ? "spec" : "off",
		}),
		saveMode: ({ data }) => bridge.setEnabled(data.mode !== "off"),
	};
}

/** The calls of the memory this page shows (hooks: call at the top level). */
export function useMemoryApi(source?: MemorySource) {
	const [chosen] = useMemorySource();
	const showing = source ?? chosen;
	const cloud = {
		readMemory: useServerFn(readMemoryFn),
		readDreams: useServerFn(readMemoryDreamsFn),
		readGraph: useServerFn(readMemoryGraphFn),
		readHistory: useServerFn(readMemoryHistoryFn),
		editMemory: useServerFn(editMemoryFn),
		clearMemory: useServerFn(clearMemoryFn),
		readMode: useServerFn(readMemoryModeFn),
		saveMode: useServerFn(saveMemoryModeFn),
	} as unknown as MemoryApi;
	const bridge = localMemoryBridge();
	const api: MemoryApi =
		showing === "local" && bridge ? localMemoryApi(bridge) : cloud;
	return { source: showing, api };
}
