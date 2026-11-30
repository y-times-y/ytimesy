/**
 * The desktop app's "continue a session from this computer" panel, as rules:
 * what a session row says, which answers a plan starts with, and what still
 * stops the import. The panel (features/local-import/desktop-handoff.tsx)
 * only renders these.
 */
import type {
	HandoffChoices,
	HandoffPlanView,
	LocalSessionSummary,
} from "./desktop-bridge";
import { LOCAL_AGENT_NAMES } from "./local-import-view";

/** Nothing pushed but tracked changes, no .env value uploaded: the safe start. */
export function initialChoices(plan?: HandoffPlanView | null): HandoffChoices {
	return {
		pushUntracked: false,
		allowPublic: false,
		secretNames: [],
		...(plan?.target.kind === "no-repository" && plan.target.canCreateRepository
			? { createRepository: plan.target.suggestedName }
			: {}),
	};
}

const REPOSITORY_NAME = /^[A-Za-z0-9_.-]{1,100}$/;

/** Why "Continue in cloud" cannot run yet; null when it can. */
export function handoffBlocker(
	plan: HandoffPlanView,
	choices: HandoffChoices,
): string | null {
	switch (plan.target.kind) {
		case "grant-access":
			return `Give the ytimesy GitHub app access to ${plan.target.repository}, then check again.`;
		case "no-repository":
			if (!plan.target.canCreateRepository)
				return "This folder has no GitHub repository. Install the GitHub CLI (gh) and sign in with `gh auth login` to create one, or add a GitHub remote, then check again.";
			if (
				!choices.createRepository ||
				!REPOSITORY_NAME.test(choices.createRepository)
			)
				return "Name the new repository: letters, digits, '.', '_' and '-' only.";
			return null;
		case "project":
			break;
	}
	const untracked = plan.branch?.untracked.length ?? 0;
	if (
		choices.pushUntracked &&
		untracked > 0 &&
		(plan.branch?.visibility === "public" ||
			plan.branch?.visibility === "unknown") &&
		!choices.allowPublic
	)
		return `${plan.target.repository} may be public: confirm pushing untracked files there, or leave them out.`;
	// Anything else the CLI asks for that these controls do not answer.
	return plan.needs[0] ?? null;
}

/** "Claude Code · ~/code/app · main · 42 messages". */
export function sessionMeta(session: LocalSessionSummary) {
	return [
		LOCAL_AGENT_NAMES[session.agent] ?? session.agent,
		session.display,
		session.branch,
		`${session.messages} ${session.messages === 1 ? "message" : "messages"}`,
	]
		.filter(Boolean)
		.join(" · ");
}

/** The row's title: the session's own, or its folder's name. */
export function sessionTitle(session: LocalSessionSummary) {
	if (session.title) return session.title;
	const name = session.folder.split(/[\\/]/).filter(Boolean).pop();
	return name ? `Session in ${name}` : "Untitled session";
}

/** Sessions whose title, folder, branch or repository contain the query. */
export function filterSessions(
	sessions: readonly LocalSessionSummary[],
	query: string,
) {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (!words.length) return sessions;
	return sessions.filter((session) => {
		const text = [
			session.title,
			session.display,
			session.branch,
			session.repository,
			LOCAL_AGENT_NAMES[session.agent],
		]
			.filter(Boolean)
			.join(" ")
			.toLowerCase();
		return words.every((word) => text.includes(word));
	});
}
