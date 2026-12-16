/**
 * A style hook for the agent's work: while a turn runs in the open chat the
 * page's root carries `data-agent-turn="running"`, so a user style or a theme
 * can react with CSS alone (`:root[data-agent-turn="running"] { ... }`).
 */
export function markAgentTurn(
	root: { dataset: Record<string, string | undefined> },
	running: boolean,
) {
	if (running) root.dataset.agentTurn = "running";
	else delete root.dataset.agentTurn;
}
