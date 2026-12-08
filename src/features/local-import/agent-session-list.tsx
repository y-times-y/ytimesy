import {
	AGENT_SESSION_PLACES,
	type AgentSessionRow,
	type AgentSessionsAnswer,
	groupSessionsByFolder,
	noSessionsLine,
	sessionAge,
	sessionMatches,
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
export function AgentSessionList({
	answer,
	query,
	currentFolder,
	now,
	agents = LOCAL_AGENTS,
	onChoose,
}: {
	readonly answer: AgentSessionsAnswer;
	readonly query: string;
	readonly currentFolder?: string | null;
	readonly now: number;
	/** The agents whose quiet lines show (all, or the one Settings filtered to). */
	readonly agents?: readonly LocalAgent[];
	readonly onChoose: (session: AgentSessionRow) => void;
}) {
	const shown = answer.sessions.filter((row) => sessionMatches(row, query));
	const groups = groupSessionsByFolder(shown, currentFolder);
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
			{groups.map((group) => (
				<section
					key={group.folder}
					className="agent-sessions-group"
					aria-label={group.display}
				>
					<h3 className="agent-sessions-folder" title={group.folder}>
						{group.display}
						{group.current ? (
							<span className="agent-sessions-current">This project</span>
						) : null}
					</h3>
					<ul>
						{group.sessions.map((session) => (
							<li key={session.id}>
								<button
									type="button"
									className="agent-sessions-row"
									data-agent={session.agent}
									onClick={() => onChoose(session)}
								>
									<LocalAgentMark agent={session.agent} size={16} />
									<span className="agent-sessions-title">
										{session.title ?? "Untitled session"}
									</span>
									<span className="agent-sessions-meta">
										{session.messages} messages
									</span>
									<span className="agent-sessions-when">
										{sessionAge(session.updatedAt, now)}
									</span>
								</button>
							</li>
						))}
					</ul>
				</section>
			))}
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
