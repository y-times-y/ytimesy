import {
	chatForIssue,
	type IssueSummary,
	issueNumberFromChatTitle,
} from "#/domain/github-issues";
import { type Chat, type Project, projectName } from "./chats";

export type IssueRow = {
	readonly projectId: string;
	readonly name: string;
	readonly issue: IssueSummary;
};

/** Every project's issues: those waiting on the person first, then the newest. */
export function issueRows(
	projects: readonly Project[],
	read: Readonly<Record<string, readonly IssueSummary[]>>,
	query: string,
): IssueRow[] {
	const needle = query.trim().toLowerCase();
	const matches = ({ title, number, labels }: IssueSummary) =>
		!needle ||
		title.toLowerCase().includes(needle) ||
		`#${number}`.includes(needle) ||
		labels.some(({ name }) => name.toLowerCase().includes(needle));
	return projects
		.flatMap((project) =>
			(read[project.id] ?? []).filter(matches).map((issue) => ({
				projectId: project.id,
				name: projectName(project),
				issue,
			})),
		)
		.sort(
			(a, b) =>
				Number(b.issue.waiting ?? false) - Number(a.issue.waiting ?? false) ||
				Date.parse(b.issue.updatedAt) - Date.parse(a.issue.updatedAt),
		);
}

/** The thread on a pull request that closes it, else the one started for it. */
export function threadForIssue(
	chats: readonly Chat[],
	projectId: string,
	issue: Pick<IssueSummary, "number" | "pullRequests">,
): Chat | undefined {
	const byHead = new Map<string, Chat>();
	const byIssue = new Map<number, Chat>();
	for (const chat of chats) {
		if (chat.projectId !== projectId) continue;
		const head = chat.workingBranch;
		if (head && !byHead.has(head)) byHead.set(head, chat);
		const number = issueNumberFromChatTitle(chat.title);
		if (number !== null && !byIssue.has(number)) byIssue.set(number, chat);
	}
	return chatForIssue({
		pullRequests: issue.pullRequests,
		byHead,
		byIssue,
		number: issue.number,
	});
}
