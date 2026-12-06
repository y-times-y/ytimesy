import type { AgentSessionsAnswer } from "./agent-sessions-view";
import {
	AGENT_SESSION_PLACES,
	AGENT_SESSIONS_LISTED,
} from "./agent-sessions-view";
import {
	LOCAL_AGENT_NAMES,
	LOCAL_AGENTS,
	type LocalAgent,
} from "./local-import-view";

/**
 * What a scan of this computer's coding-agent sessions is doing, as the
 * onboarding step and Settings show it. Counts only: the titles stay in the
 * dialog, and none of it leaves the app.
 */
export type SessionScan =
	| { readonly kind: "off" }
	| { readonly kind: "scanning" }
	| { readonly kind: "error" }
	| { readonly kind: "ready"; readonly answer: AgentSessionsAnswer };

export type AgentSessionCount = {
	readonly agent: LocalAgent;
	readonly name: string;
	readonly count: number;
	/** found: sessions listed; none: looked, nothing there; error: could not read. */
	readonly state: "found" | "none" | "error";
	/** The agent's own short problem line, when it could not be read. */
	readonly message: string | null;
	/** Where it looked, for a tooltip. */
	readonly place: string;
};

/** One entry per agent, in the list's order. */
export function agentSessionCounts(
	answer: AgentSessionsAnswer,
): AgentSessionCount[] {
	const problems = new Map(answer.problems.map((p) => [p.agent, p.message]));
	return LOCAL_AGENTS.map((agent) => {
		const count = answer.sessions.filter((row) => row.agent === agent).length;
		const message = problems.get(agent) ?? null;
		return {
			agent,
			name: LOCAL_AGENT_NAMES[agent],
			count,
			state: message !== null ? "error" : count > 0 ? "found" : "none",
			message,
			place: AGENT_SESSION_PLACES[agent],
		};
	});
}

/** Agents that have sessions, most first (the onboarding step hides the rest). */
export function foundAgents(answer: AgentSessionsAnswer): AgentSessionCount[] {
	return agentSessionCounts(answer)
		.filter((entry) => entry.state === "found")
		.sort((a, b) => b.count - a.count);
}

/** "32" or, when the list was cut at its bound, "300+" (older ones are not counted). */
export function countLabel(count: number, answer: AgentSessionsAnswer) {
	return answer.truncated && count >= AGENT_SESSIONS_LISTED
		? `${AGENT_SESSIONS_LISTED}+`
		: String(count);
}

/** The step has something to offer once at least one agent has a session. */
export function hasSessionsToBring(scan: SessionScan) {
	return scan.kind === "ready" && foundAgents(scan.answer).length > 0;
}

/** Where all the agents keep their sessions, one tooltip line. */
export function sessionPlacesLine() {
	return LOCAL_AGENTS.map(
		(agent) => `${LOCAL_AGENT_NAMES[agent]}: ${AGENT_SESSION_PLACES[agent]}`,
	).join("\n");
}
