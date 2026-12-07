import { visibleWorkspacePath } from "./visible-workspace-path";

const MAX_WORKSPACE_EXPLORER_PATHS = 4000;
const MAX_WORKSPACE_SOURCE_CHARS = 200_000;

export type WorkspaceExplorerListing = {
	readonly root: string | null;
	readonly paths: readonly string[];
	/**
	 * No machine for this chat yet, one still starting (the chat has run a
	 * turn but its machine is not bound yet), or it is asleep: then the paths,
	 * when there are any, are the files its git index tracks.
	 */
	readonly machine?: "none" | "starting" | "asleep";
	/** The file Files opens first, read with the listing; null if it has no text. */
	readonly opened?: WorkspaceSourceFile | null;
};

export type WorkspaceSourceFile = {
	readonly path: string;
	readonly text: string;
	/** A file on this computer: the hash of the bytes read, for a save to detect a change. */
	readonly version?: string;
};

export type WorkspaceSourceWrite =
	| { readonly ok: true; readonly path: string }
	| { readonly ok: false; readonly reason: "asleep" | "invalid" | "failed" };

export function parseWorkspaceExplorerListing(
	output: string,
): WorkspaceExplorerListing {
	const lines = output.split(/\r?\n/);
	let root: string | null = null;
	const paths: string[] = [];
	for (const raw of lines) {
		const line = raw.trim();
		if (!line) continue;
		if (line.startsWith("PROJECT_CWD=")) {
			const next = line.slice("PROJECT_CWD=".length).trim();
			if (next) root = next.replace(/\/+$/, "");
			continue;
		}
		if (line.startsWith("{") || line.includes("\0")) continue;
		const path = visibleWorkspacePath(line);
		if (!path || path.includes("..")) continue;
		paths.push(path);
		if (paths.length >= MAX_WORKSPACE_EXPLORER_PATHS) break;
	}
	return { root, paths };
}

export function workspaceSourcePath(
	root: string,
	requested: string,
): string | null {
	const base = root.replace(/\/+$/, "");
	if (!base) return null;
	const raw = requested.replace(/\\/g, "/");
	const absolute = raw.startsWith("/")
		? raw
		: `${base}/${visibleWorkspacePath(raw)}`;
	const normalized = absolute.replace(/\/+/g, "/");
	if (normalized !== base && !normalized.startsWith(`${base}/`)) return null;
	if (normalized.includes("/../") || normalized.endsWith("/..")) return null;
	return normalized;
}

export function workspaceSourceText(contents: string | null): string | null {
	if (contents == null) return null;
	if (contents.includes("\0")) return null;
	if (contents.length <= MAX_WORKSPACE_SOURCE_CHARS) return contents;
	return `${contents.slice(0, MAX_WORKSPACE_SOURCE_CHARS)}\n`;
}

export function workspaceSourceWriteText(text: string): string | null {
	if (text.includes("\0")) return null;
	if (text.length > MAX_WORKSPACE_SOURCE_CHARS) return null;
	return text;
}

export function fileEditorSaveHotkey(event: {
	readonly metaKey: boolean;
	readonly ctrlKey: boolean;
	readonly key: string;
}): boolean {
	return (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s";
}

export function fileEditorSaveShortcut(platform: string): string {
	return /Mac|iPhone|iPad|iPod/i.test(platform) ? "⌘S" : "Ctrl+S";
}
