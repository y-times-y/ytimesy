import type { DiffPreviewHunk } from "./diff-preview";

/**
 * The data each part's frame receives as `part.input` (mod-parts.ts): plain,
 * bounded and only what the part shows. The shapes are part of the mod API
 * (documented in the Customize skill), so fields are only ever added.
 */

const MAX_THREADS = 300;
const MAX_TEXT = 512 * 1024;
const MAX_DIFF_LINES = 4000;

export type ThreadForMods = {
	readonly id: string;
	readonly title: string;
	readonly project: string | null;
	/** "needs-you", "working" or "done", as the built-in list groups it. */
	readonly status: string;
	readonly updatedAt: string | null;
	readonly pinned: boolean;
	readonly selected: boolean;
	readonly model: string | null;
	readonly branch: string | null;
};

/** A Super agent's row: `title` is the name the row shows, never the chat's stored title (an internal wake can be one). */
export type SuperAgentForMods = {
	readonly id: string;
	readonly title: string;
	readonly project: string | null;
	/** As a thread's: "needs-you" and "working" count its threads' too. */
	readonly status: string;
	readonly selected: boolean;
};

export type ThreadListInput = {
	readonly selectedId: string | null;
	/** The Super agents section's rows, which the app keeps drawing itself. */
	readonly superAgents: readonly SuperAgentForMods[];
	readonly threads: readonly ThreadForMods[];
};

export function threadListInput(
	rows: readonly {
		readonly chat: {
			readonly id: string;
			readonly title: string;
			readonly updatedAt?: string | null;
			readonly listedModelId?: string | null;
			readonly workingBranch?: string | null;
		};
		readonly project: string | null;
		readonly status: string;
	}[],
	options: {
		readonly selectedId: string | null;
		readonly pinnedIds: readonly string[];
		readonly superAgents?: readonly Omit<SuperAgentForMods, "selected">[];
	},
): ThreadListInput {
	const pinned = new Set(options.pinnedIds);
	return {
		selectedId: options.selectedId,
		superAgents: (options.superAgents ?? [])
			.slice(0, MAX_THREADS)
			.map((agent) => ({
				...agent,
				selected: agent.id === options.selectedId,
			})),
		threads: rows.slice(0, MAX_THREADS).map(({ chat, project, status }) => ({
			id: chat.id,
			title: chat.title,
			project,
			status,
			updatedAt: chat.updatedAt ?? null,
			pinned: pinned.has(chat.id),
			selected: chat.id === options.selectedId,
			model: chat.listedModelId ?? null,
			branch: chat.workingBranch ?? null,
		})),
	};
}

export type FileViewerInput = {
	readonly path: string;
	readonly name: string;
	readonly extension: string;
	readonly text: string;
	/** The text was cut at 512 KB. */
	readonly truncated: boolean;
};

/** The lower-case extension a file-viewer part is chosen by ("" for none). */
export function fileExtension(path: string): string {
	const name = path.slice(path.lastIndexOf("/") + 1);
	const dot = name.lastIndexOf(".");
	return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function fileViewerInput(path: string, text: string): FileViewerInput {
	return {
		path,
		name: path.slice(path.lastIndexOf("/") + 1),
		extension: fileExtension(path),
		text: text.slice(0, MAX_TEXT),
		truncated: text.length > MAX_TEXT,
	};
}

export type DiffInput = {
	readonly path: string;
	readonly change: string;
	readonly additions: number;
	readonly deletions: number;
	readonly hunks: readonly DiffPreviewHunk[];
	/** Lines were cut at 4000. */
	readonly truncated: boolean;
};

export function diffInput(
	change: {
		readonly path: string;
		readonly change: string;
		readonly additions?: number | null;
		readonly deletions?: number | null;
	},
	hunks: readonly DiffPreviewHunk[],
): DiffInput {
	let left = MAX_DIFF_LINES;
	const kept: DiffPreviewHunk[] = [];
	for (const hunk of hunks) {
		if (left <= 0) break;
		const lines = hunk.lines.slice(0, left);
		left -= lines.length;
		kept.push({ ...hunk, lines });
	}
	const total = hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);
	return {
		path: change.path,
		change: change.change,
		additions: change.additions ?? 0,
		deletions: change.deletions ?? 0,
		hunks: kept,
		truncated: total > MAX_DIFF_LINES,
	};
}

export type CodeBlockInput = {
	readonly language: string;
	readonly code: string;
};

/** A fence's language as part keys use it: lower case, first word. */
export function codeLanguage(className: string | undefined): string {
	const match = /(?:^|\s)language-([\w+#.-]+)/.exec(className ?? "");
	return match?.[1]?.toLowerCase() ?? "";
}

export type NewThreadInput = {
	/** The project a new thread starts in, when one is chosen. */
	readonly project: string | null;
	/** The latest threads (with threads.read only). */
	readonly recent?: readonly ThreadForMods[];
};

/** `threads` is the thread list's input (ThreadListInput) when the mod may see it. */
export function newThreadInput(
	project: string | null,
	threads: unknown,
): NewThreadInput {
	const list =
		threads && typeof threads === "object" && "threads" in threads
			? (threads as ThreadListInput).threads
			: null;
	return { project, ...(list ? { recent: list.slice(0, 8) } : {}) };
}
