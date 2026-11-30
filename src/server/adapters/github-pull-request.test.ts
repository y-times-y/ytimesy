import { beforeEach, expect, it, vi } from "vitest";
import {
	ensureDraftPullRequest,
	isNothingAheadToOpen,
	listOpenPullRequests,
	listSessionPullRequests,
	mergePullRequest,
} from "./github";

const api = vi.hoisted(() => ({
	list: vi.fn(),
	create: vi.fn(),
	get: vi.fn(),
	update: vi.fn(),
	paginate: vi.fn(),
	merge: vi.fn(),
	repository: vi.fn(),
}));
vi.mock("@octokit/rest", () => ({
	Octokit: class {
		pulls = {
			list: api.list,
			create: api.create,
			get: api.get,
			update: api.update,
			merge: api.merge,
		};
		repos = { get: api.repository };
		paginate = api.paginate;
	},
}));
const draft = {
	title: "Fix parser",
	body: "Evidence",
	head: "ytimesy/fix-parser-abcd",
	base: "main",
};
const pull = {
	number: 1,
	html_url: "https://github.com/owner/repo/pull/1",
	draft: true,
	head: { ref: draft.head, repo: { full_name: "owner/repo" } },
	base: { ref: "main" },
};
beforeEach(() => {
	vi.resetAllMocks();
	api.list.mockResolvedValue({ data: [] });
	api.create.mockResolvedValue({ data: pull });
	api.update.mockResolvedValue({ data: pull });
});
it("reuses the existing open PR on follow-up handoffs and refreshes its description", async () => {
	api.list.mockResolvedValue({ data: [pull] });
	expect((await ensureDraftPullRequest("token", "owner/repo", draft)).url).toBe(
		pull.html_url,
	);
	expect(api.create).not.toHaveBeenCalled();
	expect(api.update).toHaveBeenCalledWith(
		expect.objectContaining({ pull_number: 1, body: "Evidence" }),
	);
	expect(api.list).toHaveBeenCalledWith(
		expect.objectContaining({
			head: `owner:${draft.head}`,
			base: "main",
			state: "open",
		}),
	);
});
it("keeps an evidence section and does not wipe a real description with a placeholder", async () => {
	const evidence =
		"<!-- ytimesy-evidence:start sha=abc plan=auto -->\n## Evidence\n\nKept.\n<!-- ytimesy-evidence:end -->";
	api.list.mockResolvedValue({
		data: [
			{
				...pull,
				body: `Automatic draft handoff from ytimesy.\n\n${evidence}`,
			},
		],
	});
	await ensureDraftPullRequest("token", "owner/repo", {
		...draft,
		body: "The parser rejects an empty token and reports the line number.",
	});
	expect(api.update).toHaveBeenCalledWith(
		expect.objectContaining({
			body: `The parser rejects an empty token and reports the line number.\n\n${evidence}`,
		}),
	);
	api.update.mockClear();
	api.list.mockResolvedValue({
		data: [
			{
				...pull,
				body: "The parser rejects an empty token and reports the line number.",
			},
		],
	});
	await ensureDraftPullRequest("token", "owner/repo", {
		...draft,
		body: "No description of this change was available from this turn, so none was invented.",
	});
	expect(api.update).not.toHaveBeenCalled();
});
it("creates a draft and recovers a simultaneous creation race", async () => {
	await ensureDraftPullRequest("token", "owner/repo", draft);
	expect(api.create).toHaveBeenCalledWith(
		expect.objectContaining({ draft: true }),
	);
	api.list
		.mockResolvedValueOnce({ data: [] })
		.mockResolvedValueOnce({ data: [pull] });
	api.create.mockRejectedValueOnce(alreadyExists);
	expect((await ensureDraftPullRequest("token", "owner/repo", draft)).url).toBe(
		pull.html_url,
	);
});
const alreadyExists = {
	status: 422,
	message: "Validation Failed",
	response: {
		data: {
			message: "Validation Failed",
			errors: [
				{
					resource: "PullRequest",
					code: "custom",
					message: `A pull request already exists for owner:${draft.head}.`,
				},
			],
		},
	},
};
it("says a PR already exists only when GitHub says so", async () => {
	api.create.mockRejectedValueOnce(alreadyExists);
	await expect(
		ensureDraftPullRequest("token", "owner/repo", draft),
	).rejects.toMatchObject({ status: 409 });
});
it("retries as a normal PR when the repository's plan has no draft PRs", async () => {
	api.create
		.mockRejectedValueOnce({
			status: 422,
			message: "Draft pull requests are not supported in this repository.",
			response: {
				data: {
					message: "Draft pull requests are not supported in this repository.",
				},
			},
		})
		.mockResolvedValueOnce({ data: { ...pull, draft: false } });
	const created = await ensureDraftPullRequest("token", "owner/repo", draft);
	expect(created).toEqual({
		number: 1,
		url: pull.html_url,
		draft: false,
		created: true,
	});
	expect(api.create).toHaveBeenNthCalledWith(
		1,
		expect.objectContaining({ draft: true }),
	);
	expect(api.create).toHaveBeenNthCalledWith(
		2,
		expect.objectContaining({ draft: false }),
	);
});
it("shows GitHub's real reason for any other refusal", async () => {
	api.create.mockRejectedValueOnce({
		status: 422,
		response: {
			data: {
				message: "Validation Failed",
				errors: [{ message: "No commits between main and ytimesy/x" }],
			},
		},
	});
	const noCommits = await ensureDraftPullRequest(
		"token",
		"owner/repo",
		draft,
	).catch((error: Response) => error);
	expect(noCommits).toMatchObject({ status: 422 });
	expect(await (noCommits as Response).text()).toMatch(/no commits ahead/);
	api.create.mockRejectedValueOnce({
		status: 422,
		response: {
			data: {
				message: "Validation Failed",
				errors: [{ message: "base: invalid branch" }],
			},
		},
	});
	const other = await ensureDraftPullRequest(
		"token",
		"owner/repo",
		draft,
	).catch((error: Response) => error);
	expect(other).toMatchObject({ status: 422 });
	expect(await (other as Response).text()).toBe(
		"GitHub refused to open the pull request: Validation Failed base: invalid branch",
	);
	expect(api.create).toHaveBeenCalledTimes(2);
});
it("says a branch with no shared history cannot have a pull request, and treats it as nothing to open", async () => {
	api.create.mockRejectedValueOnce({
		status: 422,
		response: {
			data: {
				message: "Validation Failed",
				errors: [
					{
						message: "The ytimesy/x branch has no history in common with main",
					},
				],
			},
		},
	});
	const refused = await ensureDraftPullRequest(
		"token",
		"owner/repo",
		draft,
	).catch((error: Response) => error);
	expect(refused).toMatchObject({ status: 422 });
	expect(await (refused as Response).clone().text()).toMatch(
		/no history in common/,
	);
	expect(await isNothingAheadToOpen(refused)).toBe(true);
	expect(
		await isNothingAheadToOpen(new Response("other", { status: 422 })),
	).toBe(false);
});
it("lists both current and legacy task prefixes", async () => {
	api.paginate.mockResolvedValue([
		pull,
		{ ...pull, number: 2, head: { ref: "ytimesy-legacy" } },
		{ ...pull, number: 3, head: { ref: "feature/unrelated" } },
	]);
	api.get.mockImplementation(async ({ pull_number }) => ({
		data: { ...pull, number: pull_number },
	}));
	expect(await listSessionPullRequests("token", "owner/repo")).toHaveLength(2);
	expect(api.get).toHaveBeenCalledTimes(2);
});
it("merges with a method the repository allows, preferring squash", async () => {
	api.repository.mockResolvedValue({
		data: { allow_squash_merge: false, allow_merge_commit: true },
	});
	await mergePullRequest("token", "owner/repo", 1, "abc");
	expect(api.merge).toHaveBeenCalledWith(
		expect.objectContaining({ merge_method: "merge", sha: "abc" }),
	);
	api.repository.mockResolvedValue({ data: {} });
	await mergePullRequest("token", "owner/repo", 1, "abc");
	expect(api.merge).toHaveBeenLastCalledWith(
		expect.objectContaining({ merge_method: "squash" }),
	);
});
it("explains GitHub's merge refusals instead of failing generically", async () => {
	api.repository.mockResolvedValue({ data: {} });
	api.merge.mockRejectedValueOnce({
		status: 409,
		message: "Head branch was modified.",
	});
	const moved = await mergePullRequest("token", "owner/repo", 1, "abc").catch(
		(error: Response) => error,
	);
	expect(moved).toBeInstanceOf(Response);
	expect(await (moved as Response).text()).toMatch(
		/changed since you reviewed/,
	);
	api.merge.mockRejectedValueOnce({
		status: 405,
		message:
			'Required status check "ci" is expected. - https://docs.github.com/rest',
	});
	const blocked = (await mergePullRequest(
		"token",
		"owner/repo",
		1,
		"abc",
	).catch((error: Response) => error)) as Response;
	expect(blocked.status).toBe(409);
	expect(await blocked.text()).toBe(
		'GitHub\'s branch protection blocked the merge: Required status check "ci" is expected.',
	);
	api.repository.mockResolvedValue({
		data: {
			allow_squash_merge: false,
			allow_merge_commit: false,
			allow_rebase_merge: false,
		},
	});
	await expect(
		mergePullRequest("token", "owner/repo", 1, "abc"),
	).rejects.toMatchObject({ status: 409 });
});
it("lists open pull requests with the author name and avatar GitHub returns", async () => {
	api.list.mockResolvedValue({
		data: [
			{
				number: 4,
				title: "Add picker",
				html_url: "https://github.com/owner/repo/pull/4",
				draft: false,
				user: {
					login: "ada",
					avatar_url: "https://avatars.githubusercontent.com/u/1",
					name: "Ada Lovelace",
				},
			},
		],
	});
	await expect(listOpenPullRequests("token", "owner/repo")).resolves.toEqual([
		{
			number: 4,
			title: "Add picker",
			url: "https://github.com/owner/repo/pull/4",
			author: "ada",
			authorName: "Ada Lovelace",
			authorAvatarUrl: "https://avatars.githubusercontent.com/u/1",
			draft: false,
		},
	]);
});

it("reads a closed pull request's details once per update, not on every list", async () => {
	const closed = (number: number, updatedAt: string) => ({
		...pull,
		number,
		state: "closed",
		updated_at: updatedAt,
		head: { ref: `ytimesy/closed-${number}` },
	});
	api.get.mockImplementation(async ({ pull_number }) => ({
		data: { ...pull, number: pull_number, state: "closed", merged: true },
	}));
	api.paginate.mockResolvedValue([closed(901, "2026-11-30T10:00:00Z")]);
	expect(await listSessionPullRequests("token", "owner/cache")).toHaveLength(1);
	expect(await listSessionPullRequests("token", "owner/cache")).toHaveLength(1);
	expect(api.get).toHaveBeenCalledTimes(1);
	// A new update changes its key: read again.
	api.paginate.mockResolvedValue([closed(901, "2026-11-30T11:00:00Z")]);
	await listSessionPullRequests("token", "owner/cache");
	expect(api.get).toHaveBeenCalledTimes(2);
	// Another repository is a different key.
	api.paginate.mockResolvedValue([closed(901, "2026-11-30T11:00:00Z")]);
	await listSessionPullRequests("token", "owner/other");
	expect(api.get).toHaveBeenCalledTimes(3);
});

it("never keeps a pull request whose state or update time is unknown", async () => {
	api.paginate.mockResolvedValue([
		{ ...pull, number: 902, head: { ref: "ytimesy/unknown-902" } },
	]);
	api.get.mockImplementation(async ({ pull_number }) => ({
		data: { ...pull, number: pull_number },
	}));
	await listSessionPullRequests("token", "owner/unknown");
	await listSessionPullRequests("token", "owner/unknown");
	expect(api.get).toHaveBeenCalledTimes(2);
});
