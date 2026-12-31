import { readBoundedRequestBody } from "../../domain/bounded-request-body";
import {
	GH_REFUSALS,
	planGithubGraphql,
	planGithubRest,
	type RepositoryName,
} from "../../domain/github-cli-policy";
import {
	MACHINE_GH_HOST_HEADER,
	MACHINE_GH_ROUTE,
} from "../../domain/machine-gh";
import { isReaderRole, type SubagentRole } from "../../domain/subagent";
import { database } from "../adapters/database";
import { githubInstallationAccessToken } from "../adapters/github/installation-token";
import {
	type MachineGitChat,
	type MachineGitTokenOwner,
	machineGitTokens,
} from "../adapters/machine-git-tokens";
import {
	MachineGitRefusal,
	type MachineGitSources,
	machineGitSources,
	resolveMachineAccess,
} from "./machine-git-grant";

/**
 * `gh` on a chat's VM (src/domain/machine-gh.ts) reaches GitHub's API here
 * with the chat's machine token; the credential is added here and never
 * leaves. GraphQL can walk from any repository to its owner's others (and
 * an issue's timeline names others too), so everything read runs with a read
 * token GitHub itself limits to the project's repositories. Changes run as the person, after what they change is looked
 * up and found in the project.
 */
const API = "https://api.github.com";
const MAX_BODY_BYTES = 1_048_576;

export type MachineGhSources = MachineGitSources & {
	/** The chat's project's repositories. */
	projectRepositories(
		chat: MachineGitChat,
	): Promise<{ installationId: number; fullName: string }[]>;
	/** A read-only subagent's chat; such a chat gets no machine token today, and could change nothing with one. */
	onlyReads(chat: MachineGitChat): Promise<boolean>;
	/** A read-only token GitHub limits to these repositories of one installation. */
	readToken(installationId: number, names: string[]): Promise<string>;
};

/** A refusal in GitHub's error shape: gh prints `message` for the agent. */
function refusal(status: number, message: string) {
	return Response.json(
		{ message },
		{ status, headers: { "cache-control": "no-store" } },
	);
}

const OWNERS_QUERY = `query($ids:[ID!]!){nodes(ids:$ids){__typename ...on Repository{nameWithOwner} ...on RepositoryNode{repository{nameWithOwner}} ...on PullRequestReviewThread{repository{nameWithOwner}}}}`;

/** Where GitHub sends downloads (run logs, artifacts, archives): signed URLs that need no credential. */
function downloadHost(location: URL) {
	return (
		location.protocol === "https:" &&
		/(^|\.)(blob\.core\.windows\.net|actions\.githubusercontent\.com|codeload\.github\.com|objects\.githubusercontent\.com|release-assets\.githubusercontent\.com)$/.test(
			location.hostname,
		)
	);
}

export async function answerMachineGh(
	request: Request,
	sources: MachineGhSources = machineGhSources,
	tokenOwner: (token: string) => Promise<MachineGitTokenOwner | null> = (
		token,
	) => machineGitTokens.owner(token),
	/** Runs one read in the database's scope; the answer streams outside it. */
	scope: <T>(run: () => Promise<T>) => Promise<T> = (run) => run(),
	/** Wrapped: a Worker's fetch refuses to be called as another object's method. */
	upstream: typeof fetch = (input, init) => fetch(input, init),
): Promise<Response> {
	const url = new URL(request.url);
	const bearer = /^Bearer (\S{1,200})$/.exec(
		request.headers.get("authorization") ?? "",
	);
	try {
		const chat = bearer ? await scope(() => tokenOwner(bearer[1])) : null;
		if (!chat)
			return refusal(
				401,
				"This workspace's GitHub access expired; it renews on the agent's next step.",
			);
		if (request.headers.get(MACHINE_GH_HOST_HEADER) !== "api.github.com")
			return refusal(403, GH_REFUSALS.host);
		const path = url.pathname.slice(MACHINE_GH_ROUTE.length) || "/";
		const project = (repo: RepositoryName) =>
			scope(() => projectAccess(chat, repo, sources));
		const person = () => scope(() => personToken(chat, sources));
		const context = {
			chat,
			sources,
			scope,
			upstream,
			request,
			project,
			person,
		};
		return path === "/graphql"
			? await answerGraphql(context)
			: await answerRest(context, path, url.search);
	} catch (cause) {
		if (cause instanceof MachineGitRefusal)
			return refusal(cause.status, cause.message);
		if (cause instanceof RangeError)
			return refusal(413, "This request to GitHub is too large.");
		console.warn("Machine gh request failed.", {
			error: cause instanceof Error ? cause.name : "unknown",
		});
		return refusal(503, "ytimesy could not reach GitHub; try again.");
	}
}

type Context = {
	chat: MachineGitTokenOwner;
	sources: MachineGhSources;
	scope: <T>(run: () => Promise<T>) => Promise<T>;
	upstream: typeof fetch;
	request: Request;
	project(repo: RepositoryName): Promise<{ fullName: string }>;
	person(): Promise<string>;
};

/** The repository is the project's and the person still sees it; else the reason. */
async function projectAccess(
	chat: MachineGitChat,
	repo: RepositoryName,
	sources: MachineGhSources,
) {
	const fullName = `${repo.owner}/${repo.name}`;
	if (!(await sources.projectRepository(chat, fullName)))
		throw new MachineGitRefusal(403, GH_REFUSALS.repository(fullName));
	const access = await resolveMachineAccess(
		chat,
		{ ...repo, access: "read" },
		sources,
	);
	return { fullName: `${access.owner}/${access.name}` };
}

async function personToken(chat: MachineGitChat, sources: MachineGhSources) {
	if (!(await sources.chatIsLive(chat)))
		throw new MachineGitRefusal(
			401,
			"This chat's workspace credentials are no longer valid.",
		);
	return sources.githubToken(chat.userId).catch(() => {
		throw new MachineGitRefusal(
			403,
			"GitHub is not connected; the user can reconnect it in ytimesy.",
		);
	});
}

/** A read token for the project's repositories in the installation of `named` (default: the first). */
async function projectReadToken(context: Context, named: readonly string[]) {
	const all = await context.scope(() =>
		context.sources.projectRepositories(context.chat),
	);
	const wanted = new Set(named.map((name) => name.toLowerCase()));
	const chosen = wanted.size
		? all.filter((repo) => wanted.has(repo.fullName.toLowerCase()))
		: all.slice(0, 1);
	const installations = new Set(chosen.map((repo) => repo.installationId));
	const [installationId] = installations;
	if (installationId === undefined)
		throw new MachineGitRefusal(403, "This project has no GitHub repository.");
	if (installations.size > 1)
		throw new MachineGitRefusal(
			403,
			"Ask about one GitHub account's repositories at a time.",
		);
	return context.sources
		.readToken(
			installationId,
			(wanted.size ? chosen : all)
				.filter((repo) => repo.installationId === installationId)
				.map((repo) => repo.fullName.split("/")[1]),
		)
		.catch(() => {
			throw new MachineGitRefusal(
				403,
				"The ytimesy GitHub App cannot read this project's repositories; the user can check its access on GitHub.",
			);
		});
}

async function requireWriter({ chat, scope, sources }: Context) {
	if (await scope(() => sources.onlyReads(chat)))
		throw new MachineGitRefusal(403, GH_REFUSALS.reader);
}

async function requirePushSetting({ chat, scope, sources }: Context) {
	if (
		!(await scope(() =>
			sources.projectAllowsDefaultBranchPush(chat.userId, chat.projectId),
		))
	)
		throw new MachineGitRefusal(403, GH_REFUSALS.push);
}

/** `@me` means the person, also where the project's read token asks. */
async function meAsPerson(context: Context, text: string) {
	if (!/@me\b/.test(text)) return text;
	const response = await context.upstream(`${API}/user`, {
		headers: githubHeaders(new Headers(), await context.person()),
	});
	const login = response.ok
		? ((await response.json()) as { login?: unknown }).login
		: null;
	return typeof login === "string" ? text.replace(/@me\b/g, login) : text;
}

async function answerRest(context: Context, path: string, query: string) {
	const { request } = context;
	const plan = planGithubRest(request.method, path);
	if (plan.kind !== "rest")
		return refusal(
			403,
			plan.kind === "refused" ? plan.reason : GH_REFUSALS.other,
		);
	const named = plan.repository
		? [(await context.project(plan.repository)).fullName]
		: [];
	const read = request.method === "GET" || request.method === "HEAD";
	if (!read) await requireWriter(context);
	if (plan.needsPushSetting) await requirePushSetting(context);
	let search = query;
	if (path.startsWith("/search/")) {
		const params = new URLSearchParams(query);
		params.set("q", await meAsPerson(context, params.get("q") ?? ""));
		search = `?${params}`;
	}
	const body = read
		? undefined
		: await readBoundedRequestBody(request, MAX_BODY_BYTES);
	return forward(
		context,
		`${API}${path}${search}`,
		plan.as === "app"
			? await projectReadToken(context, named)
			: await context.person(),
		body || undefined,
		plan.repository,
	);
}

async function answerGraphql(context: Context) {
	const { request } = context;
	if (request.method !== "POST") return refusal(403, GH_REFUSALS.graphql);
	const body = await readBoundedRequestBody(request, MAX_BODY_BYTES);
	const plan = planGithubGraphql(body);
	if (plan.kind !== "graphql")
		return refusal(
			403,
			plan.kind === "refused" ? plan.reason : GH_REFUSALS.graphql,
		);
	const send = (token: string, sent: unknown) =>
		forward(context, `${API}/graphql`, token, JSON.stringify(sent), null);
	const sent = JSON.parse(body) as { variables?: Record<string, unknown> };
	if (plan.operation === "mutation") {
		await requireWriter(context);
		if (plan.needsPushSetting) await requirePushSetting(context);
		await targetsInProject(context, plan.nodeIds);
		return send(await context.person(), sent);
	}
	if (plan.viewerOnly) return send(await context.person(), sent);
	const named = plan.repositories.map((repo) => `${repo.owner}/${repo.name}`);
	for (const repo of plan.repositories) await context.project(repo);
	if (plan.nodeIds.length)
		named.push(...(await targetsInProject(context, plan.nodeIds)));
	for (const [name, value] of Object.entries(sent.variables ?? {}))
		if (typeof value === "string" && sent.variables)
			sent.variables[name] = await meAsPerson(context, value);
	return send(await projectReadToken(context, named), sent);
}

/** The repositories these ids belong to, all of them the project's; refused otherwise. */
async function targetsInProject(context: Context, ids: readonly string[]) {
	const response = await context.upstream(`${API}/graphql`, {
		method: "POST",
		headers: githubHeaders(new Headers(), await context.person()),
		body: JSON.stringify({ query: OWNERS_QUERY, variables: { ids } }),
	});
	const found = response.ok
		? ((await response.json()) as {
				data?: {
					nodes?: ({
						nameWithOwner?: string;
						repository?: { nameWithOwner?: string };
					} | null)[];
				};
			})
		: null;
	const names = ids.map((_, index) => {
		const node = found?.data?.nodes?.[index];
		return node?.nameWithOwner ?? node?.repository?.nameWithOwner;
	});
	const repositories = new Set<string>();
	for (const name of names) {
		if (!name) throw new MachineGitRefusal(403, GH_REFUSALS.graphql);
		repositories.add(name);
	}
	for (const name of repositories) {
		const [owner, repo] = name.split("/");
		await context.project({ owner, name: repo });
	}
	return [...repositories];
}

/** What gh asked, minus anything that identifies or authorizes the machine. */
function githubHeaders(from: Headers, token: string) {
	const headers = new Headers({
		authorization: `Bearer ${token}`,
		"user-agent": "ytimesy-gh-proxy",
		"content-type": "application/json",
	});
	for (const name of [
		"accept",
		"content-type",
		"graphql-features",
		"x-github-api-version",
		"if-none-match",
		"time-zone",
	]) {
		const value = from.get(name);
		if (value) headers.set(name, value);
	}
	return headers;
}

async function forward(
	{ request, upstream }: Context,
	target: string,
	token: string,
	body: string | undefined,
	repository: RepositoryName | null,
) {
	const headers = githubHeaders(request.headers, token);
	const read = request.method === "GET" || request.method === "HEAD";
	let response = await upstream(target, {
		method: request.method,
		headers,
		body,
		redirect: "manual",
		signal: request.signal,
	});
	if (
		response.status >= 300 &&
		response.status < 400 &&
		response.status !== 304
	) {
		const location = new URL(response.headers.get("location") ?? "", target);
		await response.body?.cancel();
		// A renamed repository answers by its number; a download needs no credential.
		const renamed =
			repository !== null &&
			location.origin === API &&
			/^\/repositories\/\d+(\/|$)/.test(location.pathname);
		if (!read || !(renamed || downloadHost(location)))
			return refusal(502, "GitHub sent gh somewhere ytimesy does not follow.");
		response = await upstream(location.href, {
			method: request.method,
			headers: renamed ? headers : { "user-agent": "ytimesy-gh-proxy" },
			redirect: "manual",
			signal: request.signal,
		});
		if (response.status >= 300 && response.status < 400) {
			await response.body?.cancel();
			return refusal(502, "GitHub sent gh somewhere ytimesy does not follow.");
		}
	}
	if (response.status === 401) {
		await response.body?.cancel();
		return refusal(
			403,
			"GitHub refused this account's connection; the user can reconnect GitHub in ytimesy.",
		);
	}
	const answer = new Headers({ "cache-control": "no-store" });
	for (const name of [
		"content-type",
		"etag",
		"retry-after",
		"x-github-request-id",
		"x-ratelimit-limit",
		"x-ratelimit-remaining",
		"x-ratelimit-reset",
		"x-ratelimit-resource",
	]) {
		const value = response.headers.get(name);
		if (value) answer.set(name, value);
	}
	// The next page is linked by the repository's number, which names no
	// repository this can check; the name it was asked by does.
	const link = response.headers.get("link");
	if (link)
		answer.set(
			"link",
			repository
				? link.replace(
						/\/repositories\/\d+(?=[/?>])/g,
						`/repos/${repository.owner}/${repository.name}`,
					)
				: link,
		);
	return new Response(response.body, {
		status: response.status,
		headers: answer,
	});
}

/** The production reads: git's, the project's repositories and a read token for them. */
export const machineGhSources: MachineGhSources = {
	...machineGitSources,
	async projectRepositories(chat) {
		const result = await database().query<{
			installationId: number;
			fullName: string;
		}>(
			`select r.installation_id::float8 as "installationId", r.full_name as "fullName"
			 from project_repository r join project p on p.id=r.project_id
			 where p.id=$1 and p.user_id=$2 order by r.full_name`,
			[chat.projectId, chat.userId],
		);
		return result.rows;
	},
	async onlyReads(chat) {
		const result = await database().query<{ role: SubagentRole | null }>(
			`select agent_role as "role" from agent_session where id=$1 and user_id=$2`,
			[chat.sessionId, chat.userId],
		);
		return isReaderRole(result.rows[0]?.role);
	},
	async readToken(installationId, names) {
		const scope = {
			repositoryNames: names,
			contents: "read",
			pullRequests: "read",
			checks: "read",
		} as const;
		// Installations approved before issues and actions were asked for lack them.
		return githubInstallationAccessToken(installationId, {
			...scope,
			issues: "read",
			actions: "read",
		}).catch(() => githubInstallationAccessToken(installationId, scope));
	},
};
