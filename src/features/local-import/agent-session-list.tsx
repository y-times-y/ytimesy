import { useVirtualizer } from "@tanstack/react-virtual";
import { useMemo } from "react";
import {
	AGENT_SESSION_PLACES,
	type AgentSessionListItem,
	type AgentSessionRow,
	type AgentSessionsAnswer,
	filterSessions,
	flattenGroups,
	groupSessionsByFolder,
	IMPORT_AS_NEW,
	IMPORT_AS_NEW_DETAIL,
	newerLine,
	noSessionsLine,
	sessionAge,
} from "#/domain/agent-sessions-view";
import { LOCAL_AGENTS, type LocalAgent } from "#/domain/local-import-view";
import { LocalAgentMark } from "./local-agent-mark";
import "./agent-session-list.css";
import "./import-primary.css";

/**
 * The sessions of the coding agents on this computer, grouped by folder (the
 * current project's folder first), with one quiet line for each agent that has
 * none or could not be read. Presentational: the dialog owns the data.
 */
/** Fixed heights (agent-session-list.css): rows are windowed, so 300 sessions cost what 30 do. */
export const SESSION_ROW_HEIGHT = 34;
export const SESSION_FOLDER_HEIGHT = 34;
/** A row whose original has newer messages: the row, then its one quiet line. */
export const SESSION_NEWER_HEIGHT = 58;
/** What shows before the list's scroll area is measured (and in a server render). */
const FIRST_VIEWPORT = { width: 600, height: 560 };

export function AgentSessionList({
	answer,
	query,
	currentFolder,
	now,
	agents = LOCAL_AGENTS,
	scrollElement = null,
	onChoose,
	onImportAsNew,
}: {
	readonly answer: AgentSessionsAnswer;
	readonly query: string;
	readonly currentFolder?: string | null;
	readonly now: number;
	/** The agents whose quiet lines show (all, or the one Settings filtered to). */
	readonly agents?: readonly LocalAgent[];
	/** The element that scrolls the list (the dialog's body). */
	readonly scrollElement?: HTMLElement | null;
	readonly onChoose: (session: AgentSessionRow) => void;
	/** "Import as new chat" on a row whose original has newer messages. Absent: no such line shows. */
	readonly onImportAsNew?: (session: AgentSessionRow) => void;
}) {
	const shown = useMemo(
		() => filterSessions(answer.sessions, query),
		[answer.sessions, query],
	);
	const items = useMemo(
		() => flattenGroups(groupSessionsByFolder(shown, currentFolder)),
		[shown, currentFolder],
	);
	const virtual = useVirtualizer({
		count: items.length,
		getScrollElement: () => scrollElement,
		estimateSize: (index) => {
			const item = items[index];
			if (item?.kind === "folder") return SESSION_FOLDER_HEIGHT;
			return item?.session.newer && onImportAsNew
				? SESSION_NEWER_HEIGHT
				: SESSION_ROW_HEIGHT;
		},
		getItemKey: (index) => {
			const item = items[index];
			return item?.kind === "session"
				? item.session.id
				: `folder:${item?.kind === "folder" ? item.group.folder : index}`;
		},
		overscan: 10,
		initialRect: FIRST_VIEWPORT,
	});
	const withSessions = new Set(answer.sessions.map((row) => row.agent));
	const problems = new Map(answer.problems.map((p) => [p.agent, p.message]));
	const quiet = agents.filter(
		(agent) => !withSessions.has(agent) || problems.has(agent),
	);
	return (
		<div className="agent-sessions">
			{shown.length === 0 && answer.sessions.length > 0 ? (
				<p className="agent-sessions-empty">No session matches.</p>
			) : null}
			<div
				className="agent-sessions-window"
				style={{ height: virtual.getTotalSize() }}
			>
				{virtual.getVirtualItems().map((slot) => {
					const item = items[slot.index] as AgentSessionListItem;
					return (
						<div
							key={slot.key}
							className="agent-sessions-slot"
							style={{
								height: slot.size,
								transform: `translateY(${slot.start}px)`,
							}}
						>
							{item.kind === "folder" ? (
								<h3 className="agent-sessions-folder" title={item.group.folder}>
									{item.group.display}
									{item.group.current ? (
										<span className="agent-sessions-current">This project</span>
									) : null}
								</h3>
							) : (
								<>
									<button
										type="button"
										className="agent-sessions-row"
										data-agent={item.session.agent}
										data-session-id={item.session.id}
										onClick={() => onChoose(item.session)}
									>
										<LocalAgentMark agent={item.session.agent} size={16} />
										<span className="agent-sessions-title">
											{item.session.title ?? "Untitled session"}
										</span>
										<span className="agent-sessions-meta">
											{item.session.messages} messages
										</span>
										<span className="agent-sessions-when">
											{sessionAge(item.session.updatedAt, now)}
										</span>
									</button>
									{item.session.newer && onImportAsNew ? (
										<div className="agent-sessions-newer" data-newer="1">
											<span>{newerLine(item.session.agent)}</span>
											<button
												type="button"
												className="agent-sessions-newer-action"
												title={IMPORT_AS_NEW_DETAIL}
												onClick={() => onImportAsNew(item.session)}
											>
												{IMPORT_AS_NEW}
											</button>
										</div>
									) : null}
								</>
							)}
						</div>
					);
				})}
			</div>
			{answer.truncated ? (
				<p className="agent-sessions-note">Showing the newest sessions.</p>
			) : null}
			{query.trim() === "" ? (
				<ul className="agent-sessions-quiet">
					{quiet.map((agent) => (
						<li key={agent} title={`Looked in ${AGENT_SESSION_PLACES[agent]}`}>
							<LocalAgentMark agent={agent} size={12} />
							{problems.get(agent) ?? noSessionsLine(agent)}
						</li>
					))}
				</ul>
			) : null}
		</div>
	);
}
