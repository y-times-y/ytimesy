import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { authorizedRepository } from "../../../server/adapters/github";
import { repositoryAccess } from "../../../server/adapters/github/repository-access-cache";
import { readRepositoryAttention } from "../../../server/adapters/github/repository-attention";
import { requireUser } from "../../../server/auth/auth";
import { githubAccessToken } from "../../../server/auth/github-connection";
import { endpoint } from "../../../server/http";

const selection = z.object({
	installationId: z.coerce.number().int().positive().safe(),
	repositoryId: z.coerce.number().int().positive().safe(),
});

/** What needs attention in a repository, for the first screen of a new account (domain/first-hello.ts). */
export const Route = createFileRoute("/api/github/attention")({
	server: {
		handlers: {
			GET: ({ request }) =>
				endpoint(async () => {
					const user = await requireUser(request.headers);
					const params = selection.parse(
						Object.fromEntries(new URL(request.url).searchParams),
					);
					const token = await githubAccessToken(user.id);
					const key = { userId: user.id, ...params };
					const repository = await repositoryAccess.access(key, () =>
						authorizedRepository(
							token,
							params.installationId,
							params.repositoryId,
						),
					);
					return {
						attention: await readRepositoryAttention(
							token,
							repository.fullName,
						).catch(repositoryAccess.refused(key)),
					};
				}, request),
		},
	},
});
