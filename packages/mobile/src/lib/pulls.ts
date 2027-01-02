import type {
	PullRequestDetail,
	RepositoryPullRequest,
} from "#/domain/pull-request-review";
import { type Chat, type Project, projectName } from "./chats";
import type { DiffLine } from "./timeline";

export type PullRow = {
	readonly projectId: string;
	readonly name: string;
	readonly pull: RepositoryPullRequest;
};

/** Every project's pull requests: those waiting on the person first, then the newest. */
export function pullRows(
	projects: readonly Project[],
	read: Readonly<Record<string, readonly RepositoryPullRequest[]>>,
	query: string,
): PullRow[] {
	const needle = query.trim().toLowerCase();
	return projects
		.flatMap((project) => {
			const name = projectName(project);
			return (read[project.id] ?? [])
				.filter(
					({ title, number, head }) =>
						!needle ||
						[title, `#${number}`, head, name].some((text) =>
							text.toLowerCase().includes(needle),
						),
				)
				.map((pull): PullRow => ({ projectId: project.id, name, pull }));
		})
		.sort(
			(a, b) =>
				Number(b.pull.waiting ?? false) - Number(a.pull.waiting ?? false) ||
				Date.parse(b.pull.updatedAt) - Date.parse(a.pull.updatedAt),
		);
}

const count = (number: number, word: string) =>
	`${number} ${number === 1 ? word : `${word}s`}`;

export type StatusLine = {
	readonly about: "checks" | "review" | "merge";
	readonly state: "passed" | "failed" | "pending" | "none";
	readonly text: string;
};

function checksLine({ checks }: PullRequestDetail): StatusLine {
	const ran = checks.filter(({ state }) => state !== "skipped");
	const of = (wanted: string) =>
		ran.filter(({ state }) => state === wanted).length;
	const failed = of("failed");
	const pending = of("pending");
	const about = "checks";
	if (!ran.length) return { about, state: "none", text: "No checks" };
	if (failed)
		return {
			about,
			state: "failed",
			text: `${failed} of ${count(ran.length, "check")} failing`,
		};
	if (pending)
		return {
			about,
			state: "pending",
			text: `${pending} of ${count(ran.length, "check")} running`,
		};
	return {
		about,
		state: "passed",
		text: `${count(ran.length, "check")} passed`,
	};
}

/** Each reviewer's latest verdict; a comment after it changes nothing. */
function verdicts({ reviews }: PullRequestDetail) {
	const latest = new Map<string, string>();
	for (const { author, state } of reviews)
		if (state !== "COMMENTED") latest.set(author, state);
	return [...latest];
}

function reviewLine(pull: PullRequestDetail): StatusLine {
	const about = "review";
	const by = (state: string) =>
		verdicts(pull).find(([, verdict]) => verdict === state)?.[0];
	const against = by("CHANGES_REQUESTED");
	if (against)
		return { about, state: "failed", text: `${against} asked for changes` };
	const approved = by("APPROVED");
	if (approved)
		return { about, state: "passed", text: `Approved by ${approved}` };
	const asked = pull.requestedReviewers ?? [];
	const viewer = pull.viewer?.toLowerCase();
	if (asked.some(({ login }) => login.toLowerCase() === viewer))
		return { about, state: "pending", text: "Waiting for your review" };
	return asked[0]
		? { about, state: "pending", text: `Waiting for ${asked[0].login}` }
		: { about, state: "none", text: "No review yet" };
}

function mergeLine(pull: PullRequestDetail): StatusLine {
	const about = "merge";
	const { base, mergeable, mergeableState } = pull;
	if (mergeable === false || mergeableState === "dirty")
		return { about, state: "failed", text: `Conflicts with ${base}` };
	if (mergeableState === "behind")
		return { about, state: "failed", text: `Behind ${base}` };
	if (mergeableState === "blocked")
		return { about, state: "pending", text: "Blocked by branch rules" };
	return mergeable === null
		? { about, state: "pending", text: "Checking for conflicts" }
		: { about, state: "passed", text: `No conflicts with ${base}` };
}

/** What stands between a pull request and its merge: checks, review, conflicts. */
export const pullStatus = (pull: PullRequestDetail): readonly StatusLine[] => [
	checksLine(pull),
	reviewLine(pull),
	mergeLine(pull),
];

/** The next thing to do with it. Null: it is over. */
export function nextStep(
	pull: PullRequestDetail,
): "ready" | "fix" | "merge" | "blocked" | null {
	if (pull.state === "merged" || pull.state === "closed") return null;
	if (pull.state === "draft") return "ready";
	if (pullStatus(pull).some(({ state }) => state === "failed")) return "fix";
	return pull.mergeableState === "blocked" ? "blocked" : "merge";
}

/**
 * Whether the merge carries the person's approval: someone else's pull
 * request, which they have not approved. Under branch rules an approval can be
 * what is missing, unless checks still run.
 */
export function mergesWithApproval(pull: PullRequestDetail) {
	const viewer = pull.viewer?.toLowerCase();
	if (!viewer || viewer === pull.author.toLowerCase()) return false;
	const step = nextStep(pull);
	if (step !== "merge" && step !== "blocked") return false;
	if (step === "blocked" && checksLine(pull).state === "pending") return false;
	return !verdicts(pull).some(
		([login, state]) => login.toLowerCase() === viewer && state === "APPROVED",
	);
}

/** Whether GitHub would take a merge now, whatever the checks say. */
export const canMerge = (pull: PullRequestDetail) =>
	pull.state === "open" &&
	pull.mergeable !== false &&
	!["dirty", "behind", "blocked"].includes(pull.mergeableState ?? "");

/** The thread that works on it, and the one that reviews it. */
export function threadsForPull(
	chats: readonly Chat[],
	projectId: string,
	pull: Pick<PullRequestDetail, "number" | "head">,
) {
	const here = chats.filter((chat) => chat.projectId === projectId);
	return {
		work:
			here.find(({ workingBranch }) => workingBranch === pull.head) ??
			here.find(({ title }) => title === `Fix PR #${pull.number}`),
		review: here.find(({ title }) => title === `Review PR #${pull.number}`),
	};
}

/** The side GitHub knows a diff line on. */
export const sideOf = (kind: DiffLine["kind"]) =>
	kind === "removed" ? "LEFT" : "RIGHT";

export const lineKey = (side: string | null | undefined, line: number) =>
	`${side === "LEFT" ? "LEFT" : "RIGHT"}:${line}`;
