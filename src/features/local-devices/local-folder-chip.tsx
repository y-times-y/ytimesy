import "./local-devices.css";
import { Folder } from "lucide-react";
import { lazy, type ReactNode, Suspense, useState } from "react";
import { toast } from "sonner";
import { MenuSelect } from "#/components/ui/menu-select";
import type { AgentSessionRow } from "#/domain/agent-sessions-view";
import { desktopBridge } from "#/domain/desktop-bridge";

const ADD_FOLDER = "\u0000add";
const CONTINUE_SESSION = "\u0000continue";

// "Continue a session" loads only when the person asks for it.
const ContinueAgentSessionDialog = lazy(() =>
	import("../local-import/continue-agent-session-dialog").then((module) => ({
		default: module.ContinueAgentSessionDialog,
	})),
);

/** The last part of a folder path, for the chip (either separator). */
export function folderName(folder: string) {
	const parts = folder.split(/[\\/]+/).filter(Boolean);
	return parts.at(-1) ?? folder;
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
	onContinueSession,
	continueSessionStep,
}: {
	readonly folders: readonly { readonly name: string; readonly path: string }[];
	folder: string | null;
	onFolderChange: (folder: string) => void;
	/** This computer: the folder dialog is here. */
	canAdd: boolean;
	/**
	 * Offers "Continue a session…" (the coding agents' sessions on this
	 * computer) and receives the one chosen. Only in the desktop app.
	 */
	onContinueSession?: (session: AgentSessionRow) => void;
	/** What the dialog shows after a choice (the import step), in place of the list. */
	continueSessionStep?: ReactNode;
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
		canAdd && onContinueSession && desktopBridge()?.local?.agentSessions,
	);
	return (
		<div className="local-folder-chip" data-kind="local-folder">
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
				valueLabel={folder ? folderName(folder) : undefined}
				aria-label="Project folder"
			/>
			{continueOpen && onContinueSession ? (
				<Suspense fallback={null}>
					<ContinueAgentSessionDialog
						open
						onOpenChange={setContinueOpen}
						currentFolder={folder}
						onChoose={onContinueSession}
					>
						{continueSessionStep}
					</ContinueAgentSessionDialog>
				</Suspense>
			) : null}
		</div>
	);
}
