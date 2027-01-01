import "./local-devices.css";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { OpenedSessionView } from "#/domain/agent-sessions-view";
import { desktopBridge } from "#/domain/desktop-bridge";
import { useLocalFirstActive } from "#/domain/local-first-active";
import type { Project } from "#/domain/projects";
import { LazySessionDialog } from "../local-import/lazy-session-dialog";
import {
	warmSessionDialog,
	warmSessionDialogWhenIdle,
} from "../local-import/session-warm";
import { CHOOSE_PROJECT_LABEL, ProjectMenu } from "../sessions/project-picker";

/** The last part of a folder path, for the chip (either separator). */
export function folderName(folder: string) {
	const parts = folder.split(/[\\/]+/).filter(Boolean);
	return parts.at(-1) ?? folder;
}

/** What the chip shows for the chosen folder: the name the computer gave it (an id or a path), else the last part of the path. */
export function folderLabelFor(
	folders: readonly { readonly name: string; readonly path: string }[],
	folder: string | null,
) {
	if (!folder) return undefined;
	return (
		folders.find((entry) => entry.path === folder)?.name ?? folderName(folder)
	);
}

/** The computer's folders whose name or path has what is typed, as the menu's rows. */
export function folderRows(
	folders: readonly { readonly name: string; readonly path: string }[],
	folder: string | null,
	query: string,
) {
	const needle = query.trim().toLowerCase();
	return folders
		.filter(({ name, path }) =>
			`${name}\n${path}`.toLowerCase().includes(needle),
		)
		.map(({ name, path }) => ({
			id: path,
			name,
			title: path,
			selected: path === folder,
		}));
}

/**
 * Where a new local chat works: one of the folders the computer's owner
 * allowed (the desktop app refuses any other), in the same menu as a cloud
 * chat's projects. On this computer it also offers "Continue a session…".
 */
export function LocalFolderChip({
	folders,
	folder,
	onFolderChange,
	canAdd,
	onSessionReady,
	...menu
}: {
	readonly folders: readonly { readonly name: string; readonly path: string }[];
	folder: string | null;
	onFolderChange: (folder: string) => void;
	/** This computer: its sessions can be continued here. */
	canAdd: boolean;
	/**
	 * Offers "Continue a session…" (the coding agents' sessions on this
	 * computer) and receives the one read and ready. Only in the desktop app.
	 */
	onSessionReady?: (opened: OpenedSessionView) => void;
	projects: readonly Project[];
	/** A project was added from the menu's New project. */
	onAdded: (project: Project) => void;
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
	adding?: boolean;
	onAddingChange?: (adding: boolean) => void;
}) {
	const [continueOpen, setContinueOpen] = useState(false);
	const canContinue = Boolean(
		canAdd && onSessionReady && desktopBridge()?.local?.agentSessions,
	);
	const queryClient = useQueryClient();
	const active = useLocalFirstActive();
	// The list is read once the page is idle, and again as the pointer or focus nears the chip.
	useEffect(
		() =>
			canContinue
				? warmSessionDialogWhenIdle(queryClient, active)
				: () => undefined,
		[canContinue, active, queryClient],
	);
	return (
		<div
			className="local-folder-chip"
			data-kind="local-folder"
			onPointerEnter={() =>
				canContinue && warmSessionDialog(queryClient, active)
			}
			onFocusCapture={() =>
				canContinue && warmSessionDialog(queryClient, active)
			}
		>
			<ProjectMenu
				{...menu}
				headline
				rows={(query) => folderRows(folders, folder, query)}
				onChoose={onFolderChange}
				label={folderLabelFor(folders, folder) ?? CHOOSE_PROJECT_LABEL}
				title={folder ?? undefined}
				named={folder !== null}
				empty={folder === null}
				aria-label="Project folder"
				action={
					canContinue
						? {
								label: "Continue a session…",
								onChoose: () => setContinueOpen(true),
							}
						: undefined
				}
			/>
			{continueOpen && onSessionReady ? (
				<LazySessionDialog
					onOpenChange={setContinueOpen}
					currentFolder={folder}
					allowedFolders={folders.map((entry) => entry.path)}
					onReady={onSessionReady}
				/>
			) : null}
		</div>
	);
}
