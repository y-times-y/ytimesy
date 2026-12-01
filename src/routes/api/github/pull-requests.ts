import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import type { ListedPullRequest } from "../../../domain/sidebar-pr";
import { mergeAnswerPending } from "../../../domain/sidebar-pr";
import {
	authorizedRepository,
	listSessionPullRequests,
} from "../../../server/adapters/github";
import { repositoryAccess } from "../../../server/adapters/github/repository-access-cache";
import { requireUser } from "../../../server/auth/auth";
import { githubAccessToken } from "../../../server/auth/github-connection";
import { endpoint } from "../../../server/http";
import { recentPullRequestLists } from "../../../server/services/recent-pull-requests";

const selection = z.object({
	installationId: z.coerce.number().int().positive().safe(),
	repositoryId: z.coerce.number().int().positive().safe(),
});

export const Route = createFileRoute("/api/github/pull-requests")({
	server: {
		handlers: {
			GET: ({ request }) =>
				endpoint(async () => {
					const user = await requireUser(request.headers);
					const params = selection.parse(
						Object.fromEntries(new URL(request.url).searchParams),
					);
					const token = await githubAccessToken(user.id);
					// A minute's reuse of the access check (repository-access-cache.ts).
					const key = { userId: user.id, ...params };
					const repository = await repositoryAccess.access(key, () =>
						authorizedRepository(
							token,
							params.installationId,
							params.repositoryId,
						),
					);
					return recentPullRequestLists.read(
						`sessions:${user.id}:${params.installationId}:${params.repositoryId}`,
						async () => ({
							pullRequests: await listSessionPullRequests(
								token,
								repository.fullName,
							).catch(repositoryAccess.refused(key)),
						}),
						// GitHub is still working out whether a PR can merge: the page
						// asks again in 3 s and must get a new answer.
						(answer) =>
							!(
								answer as { pullRequests: ListedPullRequest[] }
							).pullRequests.some(mergeAnswerPending),
					);
				}, request),
		},
	},
});
