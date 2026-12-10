import "./local-devices.css";
import { useQueryClient } from "@tanstack/react-query";
import { Folder } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { MenuSelect } from "#/components/ui/menu-select";
import type { PreparedImportView } from "#/domain/agent-sessions-view";
import { desktopBridge } from "#/domain/desktop-bridge";
import { useLocalFirstActive } from "#/domain/local-first-active";
import { LazySessionDialog } from "../local-import/lazy-session-dialog";
import {
	warmSessionDialog,
	warmSessionDialogWhenIdle,
} from "../local-import/session-warm";

const ADD_FOLDER = "\u0000add";
const CONTINUE_SESSION = "\u0000continue";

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

/**
 * Where a new local chat works: one of the folders the computer's owner
 * allowed (the desktop app refuses any other). On this computer the list ends
 * with "Add folder…" and "Continue a session…"; another computer's folders
 * are added in its own app.
 */
export function LocalFolderChip({
	folders,
	folder,
	onFolderChange,
	canAdd,
	onSessionReady,
}: {
	readonly folders: readonly { readonly name: string; readonly path: string }[];
	folder: string | null;
	onFolderChange: (folder: string) => void;
	/** This computer: the folder dialog is here. */
	canAdd: boolean;
	/**
	 * Offers "Continue a session…" (the coding agents' sessions on this
	 * computer) and receives the one read and ready. Only in the desktop app.
	 */
	onSessionReady?: (prepared: PreparedImportView) => void;
}) {
	const [continueOpen, setContinueOpen] = useState(false);
	async function addFolder() {
		const local = desktopBridge()?.local;
		if (!local) return;
		const picked = await local.addFolder().catch(() => null);
		if (picked?.folder) onFolderChange(picked.folder);
		if (picked?.access) toast.error(picked.access.message);
	}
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
			<Folder className="size-3.5" aria-hidden />
			<MenuSelect
				value={folder ?? ""}
				onValueChange={(value) => {
					if (value === ADD_FOLDER) void addFolder();
					else if (value === CONTINUE_SESSION) setContinueOpen(true);
					else onFolderChange(value);
				}}
				options={[
					...folders.map(({ name, path }) => ({
						value: path,
						label: name,
						title: path,
						textValue: name,
					})),
					...(canContinue
						? [
								{
									value: CONTINUE_SESSION,
									label: "Continue a session…",
									textValue: "Continue a session",
									title:
										"Pick up a session of Claude Code, Codex or another coding agent on this computer",
								},
							]
						: []),
					...(canAdd
						? [
								{
									value: ADD_FOLDER,
									label: "Add project folder…",
									textValue: "Add folder",
								},
							]
						: []),
				]}
				placeholder={canAdd ? "Choose a project" : "No project offered"}
				valueLabel={folderLabelFor(folders, folder)}
				aria-label="Project folder"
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
