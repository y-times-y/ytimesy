import { useSyncExternalStore } from "react";
import type { CliId, CliToolsState, CliUpdateResult } from "#/domain/cli-tools";
import { desktopBridge } from "#/domain/desktop-bridge";

/**
 * The command line tools on this computer, read from the desktop app once
 * and shared by Settings and the model picker (so an update started in one
 * unlocks the other). Empty in a browser and in an app without the bridge;
 * before the app answers it is null, so the first paint never depends on it.
 */
export type CliToolsSnapshot = {
	readonly state: CliToolsState | null;
	/** The tool being updated now. */
	readonly busy: CliId | null;
	/** The update's latest short line of output. */
	readonly line: string | null;
	/** How the last update ended, until the next one starts or it is dismissed. */
	readonly result: CliUpdateResult | null;
};

const EMPTY: CliToolsSnapshot = {
	state: null,
	busy: null,
	line: null,
	result: null,
};
let snapshot = EMPTY;
const listeners = new Set<() => void>();
let detach: (() => void) | null = null;

function set(next: Partial<CliToolsSnapshot>) {
	snapshot = { ...snapshot, ...next };
	for (const listener of listeners) listener();
}

function attach() {
	const tools = desktopBridge()?.local?.cliTools;
	if (!tools || detach) return;
	let live = true;
	void tools.status().then(
		(state) => {
			if (live) set({ state });
		},
		() => undefined,
	);
	const offState = tools.onState((state) => set({ state }));
	const offProgress = tools.onProgress((progress) => {
		if (snapshot.busy === progress.id) set({ line: progress.line });
	});
	detach = () => {
		live = false;
		offState();
		offProgress();
		detach = null;
	};
}

export function subscribeCliTools(listener: () => void) {
	listeners.add(listener);
	attach();
	return () => {
		listeners.delete(listener);
		if (listeners.size === 0) detach?.();
	};
}

/** Updates one tool (the app asks first, then runs its own command for it). */
export async function updateCliTool(id: CliId) {
	const tools = desktopBridge()?.local?.cliTools;
	if (!tools || snapshot.busy) return;
	set({ busy: id, line: null, result: null });
	try {
		const result = await tools.update(id);
		// A "no" to the app's question is not a failure to show.
		set({ busy: null, line: null, result: result.cancelled ? null : result });
	} catch (error) {
		set({
			busy: null,
			line: null,
			result: {
				id,
				ok: false,
				version: null,
				message:
					error instanceof Error
						? error.message.slice(0, 160)
						: "Update failed.",
			},
		});
	}
	void tools.status().then(
		(state) => set({ state }),
		() => undefined,
	);
}

/** Whether Claude Code updates by itself. */
export async function setCliAutoUpdate(on: boolean) {
	const tools = desktopBridge()?.local?.cliTools;
	if (!tools?.setAutoUpdate) return;
	try {
		set({ state: await tools.setAutoUpdate(on) });
	} catch {
		// The switch keeps what the app last said.
	}
}

/** Looks again at what is installed and at the newest versions. */
export async function refreshCliTools() {
	const tools = desktopBridge()?.local?.cliTools;
	if (!tools) return;
	try {
		set({ state: await tools.refresh() });
	} catch {
		// The list keeps what it had.
	}
}

export function dismissCliResult() {
	set({ result: null });
}

export const cliToolsSnapshot = () => snapshot;

export function useCliTools(): CliToolsSnapshot {
	return useSyncExternalStore(
		subscribeCliTools,
		() => snapshot,
		() => EMPTY,
	);
}

/** The Claude Code CLI's installed version, or null while unknown (nothing is locked then). */
export function claudeCodeVersionOf(tools: CliToolsSnapshot): string | null {
	return (
		tools.state?.tools.find((tool) => tool.id === "claude")?.version ?? null
	);
}

/** Test hook: forget everything. */
export function resetCliToolsForTests() {
	detach?.();
	snapshot = EMPTY;
	listeners.clear();
}
