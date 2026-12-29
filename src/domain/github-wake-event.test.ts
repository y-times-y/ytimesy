import { expect, it } from "vitest";
import {
	type GithubWakeFilter,
	githubWakeEvent,
	matchesGithubWake,
} from "./github-wake-event";

const repository = { id: 7, full_name: "acme/shop" };
const checkRun = (extra: Record<string, unknown> = {}) => ({
	action: "completed",
	repository,
	installation: { id: 9 },
	sender: { login: "octo" },
	check_run: {
		id: 3,
		name: "mac tests",
		status: "completed",
		conclusion: "success",
		html_url: "https://github.com/acme/shop/runs/3",
		head_sha: "a".repeat(40),
		check_suite: { head_branch: "main" },
		pull_requests: [{ number: 12 }],
		...extra,
	},
});
const matches = (
	event: string,
	payload: unknown,
	filter: Partial<GithubWakeFilter>,
) => {
	const read = githubWakeEvent(event, payload);
	return read ? matchesGithubWake(read, { event, ...filter }) : null;
};

it("reads what a check is about", () => {
	expect(githubWakeEvent("check_run", checkRun())).toMatchObject({
		repositoryId: 7,
		installationId: 9,
		branch: "main",
		pullRequests: [12],
		name: "mac tests",
		conclusion: "success",
	});
});

it("matches each filter, and all of them together", () => {
	const filters: [Partial<GithubWakeFilter>, boolean][] = [
		[{}, true],
		[{ branch: "main" }, true],
		[{ branch: "dev" }, false],
		[{ pullRequest: 12 }, true],
		[{ pullRequest: 13 }, false],
		[{ name: "Mac Tests" }, true],
		[{ name: "linux" }, false],
		[{ conclusion: "success" }, true],
		[{ conclusion: "failure" }, false],
		[{ branch: "main", conclusion: "failure" }, false],
	];
	for (const [filter, expected] of filters)
		expect([filter, matches("check_run", checkRun(), filter)]).toEqual([
			filter,
			expected,
		]);
});

it("counts a timeout as a failure", () => {
	const timedOut = checkRun({ conclusion: "timed_out" });
	expect(matches("check_run", timedOut, { conclusion: "failure" })).toBe(true);
});

it("waits for the end of a check unless another action is asked for", () => {
	const started = { ...checkRun({ conclusion: null }), action: "created" };
	expect(matches("check_run", started, {})).toBe(false);
	expect(matches("check_run", started, { action: "created" })).toBe(true);
	const pending = {
		repository,
		state: "pending",
		context: "deploy",
		branches: [{ name: "main" }],
	};
	expect(matches("status", pending, {})).toBe(false);
	expect(matches("status", { ...pending, state: "success" }, {})).toBe(true);
});

it("does not take a fork's branch for the repository's own", () => {
	const run = {
		action: "completed",
		repository,
		workflow_run: {
			id: 1,
			name: "CI",
			conclusion: "success",
			head_branch: "main",
			head_repository: { id: 99, owner: { login: "stranger" } },
		},
	};
	expect(matches("workflow_run", run, { branch: "main" })).toBe(false);
	expect(matches("workflow_run", run, { branch: "stranger:main" })).toBe(true);
});

it("reads a push, a merge, a release and a comment", () => {
	expect(
		matches(
			"push",
			{ repository, ref: "refs/heads/main", head_commit: { message: "x" } },
			{ branch: "main" },
		),
	).toBe(true);
	const closed = (merged: boolean) => ({
		action: "closed",
		repository,
		pull_request: {
			number: 5,
			title: "t",
			merged,
			head: { ref: "f", repo: { id: 7 } },
		},
	});
	expect(
		matches("pull_request", closed(true), {
			pullRequest: 5,
			conclusion: "merged",
		}),
	).toBe(true);
	expect(matches("pull_request", closed(false), { conclusion: "merged" })).toBe(
		false,
	);
	expect(
		matches(
			"release",
			{ action: "published", repository, release: { name: "v2" } },
			{ action: "published", name: "v2" },
		),
	).toBe(true);
	const comment = githubWakeEvent("issue_comment", {
		action: "created",
		repository,
		issue: { number: 4, title: "Bug", pull_request: {} },
		comment: { body: "Please look", performed_via_github_app: { id: 55 } },
	});
	expect(comment).toMatchObject({ pullRequests: [4], viaAppId: 55 });
	expect(comment?.body).toContain("Please look");
});

it("ignores an event without a repository, and never throws on odd shapes", () => {
	expect(githubWakeEvent("installation", { action: "created" })).toBeNull();
	expect(githubWakeEvent("check_run", { repository })).not.toBeNull();
	expect(githubWakeEvent("push", null)).toBeNull();
});
