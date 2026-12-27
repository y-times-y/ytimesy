import { z } from "zod";

/**
 * GitHub's webhook events read into one shape, so a chat's wake can filter
 * any of them the same way (src/domain/chat-wake.ts). Nothing here is a list
 * of supported events: an event GitHub adds later is read by the same names.
 */

export const githubWakeFilter = z.object({
	event: z
		.string()
		.regex(/^[a-z_]{2,60}$/)
		.describe(
			"GitHub's webhook event name: check_run, check_suite, workflow_run, status, push, pull_request, pull_request_review, issue_comment, issues, release, deployment_status, ...",
		),
	repository: z
		.string()
		.max(200)
		.optional()
		.describe("owner/name; only needed when the project has several"),
	branch: z.string().min(1).max(255).optional(),
	pullRequest: z.number().int().positive().optional(),
	name: z
		.string()
		.min(1)
		.max(200)
		.optional()
		.describe("the check, workflow, status, environment or release name"),
	conclusion: z
		.string()
		.min(1)
		.max(40)
		.optional()
		.describe(
			"how it ended: success, failure (timeouts too), approved, changes_requested, merged, ...; leave out for any",
		),
	action: z
		.string()
		.min(1)
		.max(60)
		.optional()
		.describe(
			"GitHub's action, e.g. opened, published; a check or workflow waits for completed by default",
		),
});
export type GithubWakeFilter = z.infer<typeof githubWakeFilter>;

export type GithubWakeEvent = {
	readonly event: string;
	readonly repositoryId: number;
	readonly installationId: number | null;
	readonly action: string | null;
	/** A branch of a fork reads "owner:branch", so it never passes for the repository's own. */
	readonly branch: string | null;
	readonly pullRequests: readonly number[];
	readonly name: string | null;
	readonly conclusion: string | null;
	/** The GitHub App that wrote the comment, if one did. */
	readonly viaAppId: number | null;
	/** What the agent is told; outside text. */
	readonly title: string;
	readonly body: string;
};

type Json = Record<string, unknown>;
const record = (value: unknown): Json =>
	value && typeof value === "object" && !Array.isArray(value)
		? (value as Json)
		: {};
const records = (value: unknown) =>
	Array.isArray(value) ? value.slice(0, 50).map(record) : [];
const text = (value: unknown) =>
	typeof value === "string" && value.trim() ? value.trim() : null;
const id = (value: unknown) =>
	typeof value === "number" && Number.isSafeInteger(value) && value > 0
		? value
		: null;
const clip = (value: string, limit: number) =>
	value.length > limit ? `${value.slice(0, limit)}…` : value;

/** The part of a payload its event is named after. */
const SUBJECT_OF: Record<string, string> = {
	pull_request_review: "review",
	pull_request_review_comment: "comment",
	pull_request_review_thread: "thread",
	issue_comment: "comment",
	commit_comment: "comment",
	discussion_comment: "comment",
	issues: "issue",
};

function branchOf(payload: Json, subject: Json, repositoryId: number) {
	const pull = record(payload.pull_request);
	const head = record(pull.head);
	const suite = record(subject.check_suite);
	const ref = text(payload.ref);
	const name =
		text(subject.head_branch) ??
		text(suite.head_branch) ??
		text(head.ref) ??
		text(records(payload.branches)[0]?.name) ??
		ref?.replace(/^refs\/(heads|tags)\//, "") ??
		text(record(payload.deployment).ref);
	if (!name) return null;
	const headRepository = record(
		subject.head_repository ?? suite.head_repository ?? head.repo,
	);
	const headId = id(headRepository.id);
	if (headId === null || headId === repositoryId) return name;
	return `${text(record(headRepository.owner).login) ?? "fork"}:${name}`;
}

function conclusionOf(event: string, payload: Json, subject: Json) {
	if (event === "pull_request")
		return payload.action === "closed"
			? subject.merged === true
				? "merged"
				: "closed"
			: null;
	return (
		text(subject.conclusion) ??
		text(payload.state) ??
		text(subject.state)
	)?.toLowerCase();
}

/** A verified delivery as a wake reads it; null when it is not about a repository. */
export function githubWakeEvent(
	event: string,
	value: unknown,
): GithubWakeEvent | null {
	const payload = record(value);
	const repository = record(payload.repository);
	const repositoryId = id(repository.id);
	if (repositoryId === null) return null;
	const subject = record(payload[SUBJECT_OF[event] ?? event]);
	const issue = record(payload.issue);
	const pull = record(payload.pull_request);
	const pullRequests = [
		id(pull.number),
		issue.pull_request ? id(issue.number) : null,
		...records(subject.pull_requests).map((entry) => id(entry.number)),
	].filter((number) => number !== null);
	const name =
		text(subject.name) ??
		text(payload.context) ??
		text(subject.environment) ??
		text(record(payload.deployment).environment) ??
		text(subject.tag_name);
	const action = text(payload.action);
	const branch = branchOf(payload, subject, repositoryId);
	const conclusion = conclusionOf(event, payload, subject) ?? null;
	const about = text(pull.title) ?? text(issue.title);
	const number = id(pull.number) ?? id(issue.number);
	const commits = records(payload.commits);
	const facts: [string, string | null][] = [
		["repository", text(repository.full_name)],
		["name", name],
		["result", conclusion],
		["branch", branch],
		["pull requests", pullRequests.length ? pullRequests.join(", ") : null],
		["about", about ? `#${number ?? "?"} ${clip(about, 300)}` : null],
		["by", text(record(payload.sender).login)],
		[
			"commit",
			text(subject.head_sha) ??
				text(payload.after) ??
				text(payload.sha) ??
				text(record(pull.head).sha),
		],
		[
			"url",
			text(subject.html_url) ??
				text(subject.target_url) ??
				text(payload.target_url) ??
				text(payload.compare) ??
				text(pull.html_url) ??
				text(issue.html_url),
		],
	];
	const words = [
		text(subject.body),
		text(record(subject.output).summary),
		text(payload.description),
		...commits.map((commit) => text(commit.message)?.split("\n")[0] ?? null),
	].filter((line) => line !== null);
	return {
		event,
		repositoryId,
		installationId: id(record(payload.installation).id),
		action,
		branch,
		pullRequests: [...new Set(pullRequests)],
		name,
		conclusion,
		viaAppId: id(record(subject.performed_via_github_app).id),
		title: action ? `${event} ${clip(action, 60)}` : event,
		body: clip(
			[
				...facts.flatMap(([label, fact]) =>
					fact ? [`${label}: ${clip(fact, 500)}`] : [],
				),
				...(words.length ? ["", ...words] : []),
			].join("\n"),
			4000,
		),
	};
}

const RUNS_TO_AN_END = new Set([
	"check_run",
	"check_suite",
	"workflow_run",
	"workflow_job",
]);
const STATES_BEFORE_THE_END = new Set([
	"pending",
	"queued",
	"in_progress",
	"waiting",
]);
const FAILURES = new Set(["failure", "error", "timed_out", "startup_failure"]);
const same = (left: string | null, right: string) =>
	left?.toLowerCase() === right.trim().toLowerCase();

/** Whether an event is the one a wake waits for. The repository is matched by id where the wake is stored. */
export function matchesGithubWake(
	event: GithubWakeEvent,
	filter: GithubWakeFilter,
) {
	if (event.event !== filter.event) return false;
	if (filter.action !== undefined) {
		if (!same(event.action, filter.action)) return false;
	} else if (RUNS_TO_AN_END.has(event.event) && event.action !== "completed")
		return false;
	if (
		filter.conclusion === undefined &&
		filter.action === undefined &&
		event.conclusion !== null &&
		STATES_BEFORE_THE_END.has(event.conclusion)
	)
		return false;
	if (
		filter.conclusion !== undefined &&
		!same(event.conclusion, filter.conclusion) &&
		!(
			same("failure", filter.conclusion) && FAILURES.has(event.conclusion ?? "")
		)
	)
		return false;
	if (
		filter.branch !== undefined &&
		event.branch !== filter.branch.trim().replace(/^refs\/heads\//, "")
	)
		return false;
	if (
		filter.pullRequest !== undefined &&
		!event.pullRequests.includes(filter.pullRequest)
	)
		return false;
	return filter.name === undefined || same(event.name, filter.name);
}
