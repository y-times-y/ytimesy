import type { QueryClient } from "@tanstack/react-query";
import { readMemoryFn, readMemoryGraphFn } from "./memory.fn";
import {
	localMemoryApi,
	localMemoryBridge,
	memoryKey,
	readMemorySource,
} from "./memory-source";

export type MemoryView = "blocks" | "files";

/** This browser's last Memory page view. */
export const MEMORY_VIEW_KEY = "yt.memory.view";
export const DEFAULT_MEMORY_VIEW: MemoryView = "blocks";

export function parseMemoryView(raw: string | null): MemoryView {
	return raw === "files" ? "files" : DEFAULT_MEMORY_VIEW;
}

/**
 * The view to open the Memory page in. The page never renders on the
 * server (it opens from the sidebar), so reading it as the page opens, in
 * the same update, makes its first paint the final one.
 */
export function readSavedMemoryView(): MemoryView {
	try {
		return parseMemoryView(window.localStorage.getItem(MEMORY_VIEW_KEY));
	} catch {
		return DEFAULT_MEMORY_VIEW;
	}
}

export function saveMemoryView(view: MemoryView) {
	try {
		window.localStorage.setItem(MEMORY_VIEW_KEY, view);
	} catch {
		// No storage: the page opens in Blocks next time.
	}
}

/**
 * Reads what the Memory page shows first (the files, then the chat titles
 * the Blocks card names) before it opens; its queries then answer from the
 * cache.
 */
export function prefetchMemoryPage(queryClient: QueryClient) {
	const bridge = localMemoryBridge();
	if (bridge && readMemorySource() === "local") {
		void queryClient
			.fetchQuery({
				queryKey: memoryKey("local"),
				queryFn: () => localMemoryApi(bridge).readMemory(),
			})
			.catch(() => undefined);
		return;
	}
	void queryClient
		.fetchQuery({ queryKey: ["memory"], queryFn: () => readMemoryFn() })
		.then((memory) =>
			memory.available
				? queryClient.prefetchQuery({
						queryKey: ["memory-graph", memory.files],
						queryFn: () => readMemoryGraphFn(),
						staleTime: 60_000,
					})
				: undefined,
		)
		.catch(() => undefined);
}
