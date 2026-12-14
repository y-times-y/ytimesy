import { type Project, projectDisplayName } from "./projects";
import type { SidebarChat, SidebarStatusGroup } from "./sidebar-chats";

/**
 * How the sidebar's Threads list is arranged: grouped by status or by
 * project, threads sorted by activity, creation or name, projects likewise.
 * Saved per device (localStorage); the server always renders the default.
 */
export type ThreadGroupBy = "status" | "project";
export type ThreadSort = "activity" | "created" | "name";
export type ProjectSort = "activity" | "created" | "name";

export type SidebarView = {
	readonly groupBy: ThreadGroupBy;
	readonly threadSort: ThreadSort;
	readonly projectSort: ProjectSort;
};

export const DEFAULT_SIDEBAR_VIEW: SidebarView = {
	groupBy: "status",
	threadSort: "activity",
	projectSort: "activity",
};

export const SIDEBAR_VIEW_STORAGE_KEY = "ytimesy-sidebar-view";

/** Finished threads a project group lists before "Show N more". */
export const PROJECT_GROUP_VISIBLE = 8;

/**
 * Self-contained: the first-paint script inlines it
 * (src/features/app/first-paint.ts), so it may use only its argument.
 */
export function parseSidebarView(raw: string | null): SidebarView {
	let parsed: unknown = null;
	try {
		parsed = raw ? JSON.parse(raw) : null;
	} catch {
		parsed = null;
	}
	const source =
		parsed && typeof parsed === "object"
			? (parsed as Record<string, unknown>)
			: {};
	const pick = <T extends string>(
		value: unknown,
		allowed: readonly T[],
		fallback: T,
	): T => (allowed.includes(value as T) ? (value as T) : fallback);
	return {
		groupBy: pick(source.groupBy, ["status", "project"], "status"),
		threadSort: pick(
			source.threadSort,
			["activity", "created", "name"],
			"activity",
		),
		projectSort: pick(
			source.projectSort,
			["activity", "created", "name"],
			"activity",
		),
	};
}

export function sidebarViewStorageValue(view: SidebarView) {
	return JSON.stringify(view);
}

export function isDefaultSidebarView(view: SidebarView) {
	return (
		view.groupBy === DEFAULT_SIDEBAR_VIEW.groupBy &&
		view.threadSort === DEFAULT_SIDEBAR_VIEW.threadSort &&
		view.projectSort === DEFAULT_SIDEBAR_VIEW.projectSort
	);
}

type Row<P> = { readonly chat: SidebarChat; readonly project: P };

const collator = new Intl.Collator(undefined, {
	numeric: true,
	sensitivity: "base",
});

const ms = (at: string | null | undefined) => {
	const value = at ? Date.parse(at) : Number.NaN;
	return Number.isNaN(value) ? 0 : value;
};
const activityMs = (chat: SidebarChat) => ms(chat.updatedAt);
const createdMs = (chat: SidebarChat) =>
	ms(chat.createdAt) || ms(chat.updatedAt);

/**
 * Thread rows in the chosen order (stable; pinned threads stay on top in
 * every sort). Returns a new array.
 */
export function sortThreadRows<R extends { readonly chat: SidebarChat }>(
	rows: readonly R[],
	sort: ThreadSort,
	pinnedIds: readonly string[],
): R[] {
	const pinned = new Set(pinnedIds);
	const compare =
		sort === "name"
			? (a: R, b: R) => collator.compare(a.chat.title, b.chat.title)
			: sort === "created"
				? (a: R, b: R) => createdMs(b.chat) - createdMs(a.chat)
				: (a: R, b: R) => activityMs(b.chat) - activityMs(a.chat);
	return rows
		.map((row, index) => ({ row, index }))
		.sort(
			(a, b) =>
				Number(pinned.has(b.row.chat.id)) - Number(pinned.has(a.row.chat.id)) ||
				compare(a.row, b.row) ||
				a.index - b.index,
		)
		.map(({ row }) => row);
}

/**
 * Each chat once. A chat of this computer can reach the Threads list from
 * more than one source (its project's rows and the computer's own rows, and
 * again after each turn that commits in its worktree); the first row, in the
 * list's order, is the one shown.
 */
export function uniqueThreadRows<R extends { readonly chat: SidebarChat }>(
	rows: readonly R[],
): R[] {
	const seen = new Set<string>();
	return rows.filter((row) => {
		if (seen.has(row.chat.id)) return false;
		seen.add(row.chat.id);
		return true;
	});
}

export type ProjectThreadGroup<P> = {
	readonly project: P;
	/** Listed rows: working and waiting ones, the open one, the first finished ones. */
	readonly shown: readonly Row<P>[];
	/** Finished rows behind "Show N more". */
	readonly more: readonly Row<P>[];
};

/**
 * The rows grouped by project, projects in the project sort, threads in the
 * thread sort. A group lists its working and waiting threads, the open one
 * and its PROJECT_GROUP_VISIBLE most recently active finished threads; the
 * rest are `more`.
 */
export function projectThreadGroups<
	P extends Pick<Project, "id" | "name" | "fullName">,
>(
	rows: readonly Row<P>[],
	input: {
		readonly view: SidebarView;
		readonly statusOf: (chat: SidebarChat) => SidebarStatusGroup;
		readonly pinnedIds: readonly string[];
		readonly selectedChatId?: string;
	},
): ProjectThreadGroup<P>[] {
	const byProject = new Map<string, { project: P; rows: Row<P>[] }>();
	for (const row of rows) {
		const group = byProject.get(row.project.id) ?? {
			project: row.project,
			rows: [],
		};
		group.rows.push(row);
		byProject.set(row.project.id, group);
	}
	const groups = [...byProject.values()].map((group) => {
		const inActivity = sortThreadRows(group.rows, "activity", input.pinnedIds);
		let finished = 0;
		const folded = new Set<Row<P>>();
		for (const row of inActivity) {
			if (
				input.statusOf(row.chat) !== "done" ||
				row.chat.id === input.selectedChatId
			)
				continue;
			if (finished++ >= PROJECT_GROUP_VISIBLE) folded.add(row);
		}
		const sorted = sortThreadRows(
			group.rows,
			input.view.threadSort,
			input.pinnedIds,
		);
		return {
			project: group.project,
			shown: sorted.filter((row) => !folded.has(row)),
			more: sorted.filter((row) => folded.has(row)),
			latest: Math.max(0, ...group.rows.map((row) => activityMs(row.chat))),
			started: Math.min(...group.rows.map((row) => createdMs(row.chat))),
			name: projectDisplayName(group.project),
		};
	});
	const sort = input.view.projectSort;
	return groups
		.map((group, index) => ({ group, index }))
		.sort(
			(a, b) =>
				(sort === "name"
					? collator.compare(a.group.name, b.group.name)
					: sort === "created"
						? b.group.started - a.group.started
						: b.group.latest - a.group.latest) || a.index - b.index,
		)
		.map(({ group: { project, shown, more } }) => ({ project, shown, more }));
}
