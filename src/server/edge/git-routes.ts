import { z } from "zod";
import { proxyGithubGit } from "../../domain/github-git-proxy";
import { MACHINE_GH_ROUTE } from "../../domain/machine-gh";
import { timed, withStepTrace } from "../services/step-timing";
import {
	authorizeGitProxy,
	claimGitProxyGrant,
} from "./github-git-authorization";
import { answerMachineGh, machineGhSources } from "./machine-gh";
import {
	answerMachineGitGrant,
	MACHINE_GIT_GRANT_PATH,
	machineGitHooks,
	machineGitSources,
} from "./machine-git-grant";

const gitProxySecrets = z.object({
	DATABASE_URL: z.string().min(1),
	DATABASE_SSL_CA: z.string().optional(),
	GIT_PROXY_SECRET: z.string().min(32),
	GIT_PROXY_ENABLED: z.literal("1"),
});

export const isGitEdgePath = (path: string) =>
	path === MACHINE_GIT_GRANT_PATH || path.startsWith("/git/");

/**
 * The git smart-HTTP proxy (`/git/*`) and the machine's git grant, shared by
 * the edge Worker and the Node origin: only the database scope differs
 * (`scope` runs one call in it). Postgres plus fetches to GitHub; no Durable
 * Object.
 */
export function routeGitEdge(
	request: Request,
	env: Record<string, unknown>,
	scope: <T>(run: () => Promise<T>) => Promise<T>,
): Promise<Response> | Response {
	const path = new URL(request.url).pathname;
	const config = gitProxySecrets.safeParse(env);
	if (!config.success) return new Response(null, { status: 503 });
	if (path === MACHINE_GIT_GRANT_PATH)
		return withStepTrace({ git: "grant" }, () =>
			scope(() =>
				answerMachineGitGrant(
					request,
					config.data.GIT_PROXY_SECRET,
					machineGitSources,
				),
			),
		);
	const scoped =
		<A extends unknown[], T>(run: (...args: A) => Promise<T>) =>
		(...args: A) =>
			scope(() => run(...args));
	if (path === MACHINE_GH_ROUTE || path.startsWith(`${MACHINE_GH_ROUTE}/`))
		return withStepTrace({ git: "gh" }, () =>
			answerMachineGh(request, machineGhSources, undefined, scope),
		);
	const machine = machineGitHooks(machineGitSources);
	return withStepTrace(
		{ git: path.endsWith("/info/refs") ? "refs" : path.split("/").at(-1) },
		() =>
			proxyGithubGit(
				request,
				config.data.GIT_PROXY_SECRET,
				(grant) =>
					timed("git:authorize", () => scope(() => authorizeGitProxy(grant))),
				fetch,
				(nonce, expiresAt) => scope(() => claimGitProxyGrant(nonce, expiresAt)),
				{
					authorize: scoped((grant) =>
						timed("git:authorizeMachine", () => machine.authorize(grant)),
					),
					defaultBranchPush: scoped(machine.defaultBranchPush),
				},
			),
	);
}
