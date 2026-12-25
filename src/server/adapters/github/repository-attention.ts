import type { RepositoryAttention } from "../../../domain/first-hello";
import { githubClient, headChecks, repositoryOwnerName } from "../github";
import { listRepositoryPullRequests } from "./pull-request-list";

/** What a new person's first repository has open: failing checks on its default branch, and pull requests that need someone. */
export async function readRepositoryAttention(
	token: string,
	fullName: string,
): Promise<RepositoryAttention> {
	const { owner, repo } = repositoryOwnerName(fullName);
	const github = githubClient(token);
	const [branchRead, pulls] = await Promise.all([
		github.repos.get({ owner, repo }).then(async ({ data }) => ({
			defaultBranch: data.default_branch,
			checks: await headChecks(github, owner, repo, data.default_branch),
		})),
		listRepositoryPullRequests(token, fullName, "open").catch(() => []),
	]);
	const { defaultBranch, checks } = branchRead;
	const count = (state: "passed" | "pending") =>
		checks.filter((check) => check.state === state).length;
	return {
		defaultBranch,
		checks: {
			failed: [
				...new Set(
					checks
						.filter((check) => check.state === "failed")
						.map((check) => check.name),
				),
			],
			passed: count("passed"),
			pending: count("pending"),
		},
		pulls: pulls
			.map((pull) => ({
				number: pull.number,
				failedChecks: pull.checks?.failed ?? 0,
				waitingOnYou: pull.waiting === true,
			}))
			.filter((pull) => pull.failedChecks > 0 || pull.waitingOnYou)
			.slice(0, 20),
	};
}
