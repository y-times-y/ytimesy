import { ChevronRight, Folder } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import type { LocalChatListEntry } from "#/domain/local-chat-reads";
import type { Project } from "#/domain/projects";
import {
	type ImportedChatRow,
	type ImportedFolderGroup,
	importedChatGroups,
	importedFolderProject,
	importedSidebarChat,
	progressLine,
} from "#/domain/session-import-view";
import type { SidebarChat } from "#/domain/sidebar-chats";
import { useSessionImport } from "../local-import/use-session-import";
import { useAllowedFolders } from "../local-import/use-session-scan";

/** What the sidebar's own thread row needs to draw an imported chat. */
export type ImportedRowRender = (input: {
	readonly chat: SidebarChat;
	readonly project: Project;
	readonly imported: ImportedChatRow;
}) => ReactNode;

/**
 * Chats the bulk import made from coding-agent sessions, as the sidebar's own
 * rows: the folder is a project row and its sessions are the same thread rows
 * every project's threads use (the sidebar passes its row renderer), marked
 * "Imported". A folder with more than five starts collapsed. They are never
 * mixed into the real recent chats. Desktop app with local storage only.
 */
export function ImportedSessionsSection({
	entries,
	renderRow,
	renderHeader,
}: {
	readonly entries: readonly LocalChatListEntry[];
	readonly renderRow: ImportedRowRender;
	/** The section's header row, from the sidebar (same as Super agent and Threads). */
	readonly renderHeader: (progress: string | null) => ReactNode;
}) {
	const allowed = useAllowedFolders(true);
	const bulk = useSessionImport(true);
	const groups = useMemo(
		() => importedChatGroups(entries, allowed),
		[entries, allowed],
	);
	if (groups.length === 0 && bulk.status.phase !== "running") return null;
	return (
		<ImportedSessionsView
			groups={groups}
			progress={
				bulk.status.phase === "running" ? progressLine(bulk.status) : null
			}
			renderRow={renderRow}
			renderHeader={renderHeader}
		/>
	);
}

export function ImportedSessionsView({
	groups,
	progress,
	renderRow,
	renderHeader,
}: {
	readonly groups: readonly ImportedFolderGroup[];
	/** "Importing 41 of 128" while the job runs: the small indicator. */
	readonly progress: string | null;
	readonly renderRow: ImportedRowRender;
	readonly renderHeader: (progress: string | null) => ReactNode;
}) {
	return (
		<section
			className="sidebar-y-section sidebar-imported-section"
			data-section="imported"
			aria-labelledby="sidebar-section-imported"
		>
			{renderHeader(progress)}
			{groups.map((group) => (
				<Group key={group.folder} group={group} renderRow={renderRow} />
			))}
		</section>
	);
}

function Group({
	group,
	renderRow,
}: {
	readonly group: ImportedFolderGroup;
	readonly renderRow: ImportedRowRender;
}) {
	// The person's own choice wins; until then the group opens only when small
	// (a list that is still filling must not leave a big folder open).
	const [chosen, setChosen] = useState<boolean | null>(null);
	const open = chosen ?? !group.collapsed;
	const project = importedFolderProject(group);
	return (
		<div className="sidebar-imported-group" data-open={open}>
			<ul className="sidebar-chats">
				<li
					className="sidebar-chat-row sidebar-y2-row"
					data-role="y2"
					data-project-id={project.id}
				>
					<button
						type="button"
						className="sidebar-chat"
						aria-expanded={open}
						title={group.folder}
						onClick={() => setChosen(!open)}
					>
						<span className="sidebar-chat-lead" aria-hidden="true">
							<Folder size={16} strokeWidth={1.5} />
						</span>
						<span className="sidebar-chat-title">{group.name}</span>
					</button>
					<div className="sidebar-chat-trailing">
						<span className="sidebar-chat-age">{group.chats.length}</span>
						<ChevronRight
							size={14}
							strokeWidth={1.5}
							aria-hidden="true"
							className="sidebar-imported-chevron"
						/>
					</div>
				</li>
			</ul>
			{open ? (
				<ul className="sidebar-chats sidebar-threads">
					{group.chats.map((imported) =>
						renderRow({
							chat: importedSidebarChat(imported),
							project,
							imported,
						}),
					)}
				</ul>
			) : null}
		</div>
	);
}
