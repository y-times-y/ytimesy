import { ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";
import type { LocalChatListEntry } from "#/domain/local-chat-reads";
import {
	type ImportedFolderGroup,
	importedChatGroups,
	progressLine,
} from "#/domain/session-import-view";
import { useSessionImport } from "../local-import/use-session-import";
import { useAllowedFolders } from "../local-import/use-session-scan";
import "./imported-sessions-section.css";

/**
 * Chats the bulk import made from coding-agent sessions, in the sidebar's own
 * section: grouped under their folder's name, newest activity first, a folder
 * with more than five starts collapsed. They are never mixed into the real
 * recent chats. Desktop app with local storage only.
 */
export function ImportedSessionsSection({
	entries,
	selectedChatId,
	onOpen,
}: {
	readonly entries: readonly LocalChatListEntry[];
	readonly selectedChatId?: string | undefined;
	readonly onOpen: (chatId: string) => void;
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
			selectedChatId={selectedChatId}
			onOpen={onOpen}
		/>
	);
}

export function ImportedSessionsView({
	groups,
	progress,
	selectedChatId,
	onOpen,
}: {
	readonly groups: readonly ImportedFolderGroup[];
	/** "Importing 41 of 128" while the job runs: the small indicator. */
	readonly progress: string | null;
	readonly selectedChatId?: string | undefined;
	readonly onOpen: (chatId: string) => void;
}) {
	return (
		<section className="imported-sessions" aria-label="Imported sessions">
			<h3 className="imported-sessions-head">
				Imported sessions
				{progress ? (
					<span className="imported-sessions-progress">{progress}</span>
				) : null}
			</h3>
			{groups.map((group) => (
				<Group
					key={group.folder}
					group={group}
					selectedChatId={selectedChatId}
					onOpen={onOpen}
				/>
			))}
		</section>
	);
}

function Group({
	group,
	selectedChatId,
	onOpen,
}: {
	readonly group: ImportedFolderGroup;
	readonly selectedChatId?: string | undefined;
	readonly onOpen: (chatId: string) => void;
}) {
	// The person's own choice wins; until then the group opens only when small
	// (a list that is still filling must not leave a big folder open).
	const [chosen, setChosen] = useState<boolean | null>(null);
	const open = chosen ?? !group.collapsed;
	return (
		<div className="imported-group">
			<button
				type="button"
				className="imported-group-head"
				aria-expanded={open}
				title={group.folder}
				onClick={() => setChosen(!open)}
			>
				<ChevronRight
					size={13}
					aria-hidden="true"
					className={open ? "imported-chevron open" : "imported-chevron"}
				/>
				<span className="imported-group-name">{group.name}</span>
				<span className="imported-group-count">{group.chats.length}</span>
			</button>
			{open ? (
				<ul>
					{group.chats.map((chat) => (
						<li key={chat.id}>
							<button
								type="button"
								className="imported-row"
								aria-current={selectedChatId === chat.id ? "page" : undefined}
								title={`Imported from ${chat.from}`}
								onClick={() => onOpen(chat.id)}
							>
								<span className="imported-row-title">{chat.title}</span>
								<span className="imported-row-meta">
									{chat.needsFolder
										? "Add folder to continue"
										: `Imported from ${chat.from}`}
								</span>
							</button>
						</li>
					))}
				</ul>
			) : null}
		</div>
	);
}
