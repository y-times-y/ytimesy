import type {
	AgentSessionRow,
	AgentSessionsAnswer,
} from "./agent-sessions-view";

/**
 * The first screen of a new account: the app speaks first. Every line here is
 * a fixed sentence filled in with facts read from GitHub or this computer. No
 * model runs before the person connects a plan of their own.
 */

/** What a repository has open that needs someone, as GitHub says it. */
export type RepositoryAttention = {
	readonly defaultBranch: string;
	/** Checks on the default branch's latest commit. */
	readonly checks: {
		readonly failed: readonly string[];
		readonly passed: number;
		readonly pending: number;
	};
	readonly pulls: readonly {
		readonly number: number;
		readonly failedChecks: number;
		readonly waitingOnYou: boolean;
	}[];
};

export type HelloFinding = {
	readonly line: string;
	/** What the button says and the message it sends; null when nothing needs doing. */
	readonly action: { readonly label: string; readonly request: string } | null;
};

/** New: no project yet, or one project nobody has chatted in. */
export function showFirstHello(input: {
	/** Null while the list loads. */
	readonly projectCount: number | null;
	/** Chats in all projects; null while the lists load. */
	readonly chatCount: number | null;
}) {
	if (input.projectCount === 0) return true;
	return input.projectCount === 1 && input.chatCount === 0;
}

const NEXT = "What would you like to work on?";
const MAX_CHECK_NAME = 60;

/** A check's name is written by whoever set up the repository's CI: one short plain line. */
function checkName(name: string) {
	const line = name
		.replace(/[\p{C}\s]+/gu, " ")
		.replace(/["“”`]/g, "")
		.trim();
	return line.length > MAX_CHECK_NAME
		? `${line.slice(0, MAX_CHECK_NAME - 1).trimEnd()}…`
		: line;
}

/** The one thing worth saying about a repository: a broken default branch first, then pull requests. */
export function repositoryFinding(
	repositoryName: string,
	attention: RepositoryAttention | null,
): HelloFinding {
	if (!attention)
		return { line: `${repositoryName} is ready. ${NEXT}`, action: null };
	const { failed, passed, pending } = attention.checks;
	const branch = attention.defaultBranch;
	const first = failed[0];
	if (first !== undefined) {
		const name = checkName(first);
		const more = failed.length - 1;
		const others = more === 0 ? "" : ` and ${more} more`;
		return {
			line: `“${name}”${others} ${more === 0 ? "is" : "are"} failing on ${branch}. Want me to fix ${more === 0 ? "it" : "them"}?`,
			action: {
				label: more === 0 ? "Fix it" : "Fix them",
				request:
					more === 0
						? `Fix the failing check "${name}" on ${branch}.`
						: `Fix the ${failed.length} failing checks on ${branch}, starting with "${name}".`,
			},
		};
	}
	const broken = attention.pulls.find((pull) => pull.failedChecks > 0);
	if (broken)
		return {
			line: `Pull request #${broken.number} has ${broken.failedChecks === 1 ? "a failing check" : `${broken.failedChecks} failing checks`}. Want me to look?`,
			action: {
				label: "Fix it",
				request: `Fix the failing checks on pull request #${broken.number}.`,
			},
		};
	const waiting = attention.pulls.find((pull) => pull.waitingOnYou);
	if (waiting)
		return {
			line: `Pull request #${waiting.number} is waiting on you. Want me to go through it first?`,
			action: {
				label: "Go through it",
				request: `Review pull request #${waiting.number} and tell me what matters.`,
			},
		};
	if (passed > 0 && pending === 0)
		return {
			line: `${repositoryName} is in good shape: every check passes on ${branch}. ${NEXT}`,
			action: null,
		};
	return { line: `${repositoryName} is ready. ${NEXT}`, action: null };
}

/** "Hi Maya." from the account's name, or "Hi." when it has none worth saying. */
export function helloGreeting(accountName: string | null | undefined) {
	const first = accountName?.trim().split(/\s+/)[0] ?? "";
	return /^[\p{L}][\p{L}\p{M}'’-]{0,23}$/u.test(first) ? `Hi ${first}.` : "Hi.";
}

/** What Carry on says to the agent, in the session it continues. */
export const CARRY_ON_TEXT = "Carry on from where we stopped.";

const RECENT_MS = 14 * 24 * 60 * 60_000;

/** The newest coding session on this computer worth offering to carry on. */
export function sessionToCarryOn(
	answer: AgentSessionsAnswer | null,
	now: number,
): AgentSessionRow | null {
	if (!answer) return null;
	let newest: AgentSessionRow | null = null;
	for (const row of answer.sessions) {
		if (!row.title?.trim() || row.messages < 2) continue;
		if (now - row.updatedAt > RECENT_MS) continue;
		if (!newest || row.updatedAt > newest.updatedAt) newest = row;
	}
	return newest;
}

const MAX_TITLE = 70;

export function carryOnLine(session: AgentSessionRow) {
	const title = (session.title ?? "").replace(/\s+/g, " ").trim();
	const shown =
		title.length > MAX_TITLE
			? `${title.slice(0, MAX_TITLE - 1).trimEnd()}…`
			: title;
	const folder = session.display.split(/[\\/]/).filter(Boolean).at(-1);
	return `You were last working on “${shown}”${folder ? ` in ${folder}` : ""}. Want to carry on?`;
}
