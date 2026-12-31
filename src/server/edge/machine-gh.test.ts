import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import {
	type FragmentDefinitionNode,
	Kind,
	type OperationDefinitionNode,
	parse,
	type SelectionSetNode,
} from "graphql";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { GH_REFUSALS } from "../../domain/github-cli-policy";
import { MACHINE_GH_ROUTE } from "../../domain/machine-gh";
import {
	machineGitReleaseScript,
	machineGitSetupScript,
} from "../../domain/machine-git";
import { isGitEdgePath } from "./git-routes";
import { answerMachineGh, type MachineGhSources } from "./machine-gh";

const SESSION = "00000000-0000-4000-8000-0000000000aa";
const TOKEN = `ygm_${"1".repeat(64)}`;
const PERSON = "ghu_person_secret";
const APP = "ghs_app_secret";
const chat = {
	userId: "alice",
	sessionId: SESSION,
	projectId: "00000000-0000-4000-8000-000000000001",
	holder: "step" as const,
};
let pushAllowed = false;
let onlyReads = false;
let live = true;
let connected = true;

const sources: MachineGhSources = {
	chatIsLive: async () => live,
	projectRepository: async (_chat, name) =>
		name.toLowerCase() === "acme/app"
			? { installationId: 11, fullName: "acme/app" }
			: null,
	projectRepositories: async () => [
		{ installationId: 11, fullName: "acme/app" },
	],
	githubToken: async () => {
		if (!connected) throw new Error("not connected");
		return PERSON;
	},
	repository: async () => ({
		private: true,
		defaultBranch: "main",
		push: true,
	}),
	installationToken: async () => "ghs_git",
	readToken: async (_installation, names) => `${APP}:${names.join()}`,
	projectAllowsDefaultBranchPush: async () => pushAllowed,
	onlyReads: async () => onlyReads,
};

/** GitHub: what each request carried, and enough answers for the real gh. */
type Seen = { method: string; url: string; token: string; body: string };
const seen: Seen[] = [];
const PULL = {
	id: "PR_5",
	number: 5,
	title: "Fix the thing",
	state: "OPEN",
	url: "https://github.com/acme/app/pull/5",
	body: "The body",
	headRefName: "fix",
	baseRefName: "main",
	headRepositoryOwner: { id: "U_1", login: "acme" },
	headRepository: { id: "R_1", name: "app" },
	isCrossRepository: false,
	isDraft: false,
	createdAt: "2026-12-01T00:00:00Z",
	author: { login: "alice" },
	commits: { totalCount: 1 },
	mergeStateStatus: "CLEAN",
	mergeable: "MERGEABLE",
};
const LIST = {
	nodes: [],
	edges: [],
	pageInfo: { hasNextPage: false },
	totalCount: 0,
};
Object.assign(PULL, {
	comments: LIST,
	reviews: LIST,
	labels: LIST,
	assignees: LIST,
});
const ISSUE = {
	__typename: "Issue",
	id: "I_6",
	number: 6,
	title: "An issue",
	state: "OPEN",
	url: "https://github.com/acme/app/issues/6",
	labels: LIST,
};
const REPOSITORY = {
	id: "R_1",
	name: "app",
	nameWithOwner: "acme/app",
	owner: { login: "acme" },
	hasIssuesEnabled: true,
	viewerPermission: "WRITE",
	defaultBranchRef: { name: "main" },
	pullRequest: PULL,
	pullRequests: { ...LIST, totalCount: 1, nodes: [PULL] },
	issue: ISSUE,
	issueOrPullRequest: ISSUE,
	issues: { ...LIST, totalCount: 1, nodes: [ISSUE] },
	labels: { ...LIST, totalCount: 1, nodes: [{ id: "L_1", name: "bug" }] },
};
const OWNERS: Record<string, string> = {
	PR_5: "acme/app",
	I_6: "acme/app",
	R_1: "acme/app",
	PR_9: "acme/secret",
};

async function github(input: RequestInfo | URL, init: RequestInit = {}) {
	const url = new URL(String(input));
	const body = typeof init.body === "string" ? init.body : "";
	const headers = new Headers(init.headers);
	seen.push({
		method: init.method ?? "GET",
		url: url.href,
		token: (headers.get("authorization") ?? "").replace("Bearer ", ""),
		body,
	});
	if (url.hostname === "logs.blob.core.windows.net")
		return new Response("LOG LINE");
	if (url.pathname === "/user") return Response.json({ login: "alice" });
	if (url.pathname.endsWith("/logs"))
		return new Response(null, {
			status: 302,
			headers: { location: "https://logs.blob.core.windows.net/x?sig=1" },
		});
	if (url.pathname.endsWith("/files"))
		return new Response(null, {
			status: 302,
			headers: { location: "https://evil.example/x" },
		});
	if (url.pathname.endsWith("/commits"))
		return Response.json([], {
			headers: {
				link: '<https://api.github.com/repositories/77/commits?page=2>; rel="next"',
				"set-cookie": "a=b",
			},
		});
	if (url.pathname.endsWith("/labels"))
		return Response.json({ message: "Bad credentials" }, { status: 401 });
	if (url.pathname !== "/graphql") return Response.json({ ok: true });
	const { query, variables } = JSON.parse(body);
	if (query.includes("nodes(ids:$ids)"))
		return Response.json({
			data: {
				nodes: variables.ids.map((id: string) =>
					OWNERS[id] ? { repository: { nameWithOwner: OWNERS[id] } } : null,
				),
			},
		});
	return Response.json({ data: answerQuery(query) });
}

/** Only the fields asked for, as GitHub answers: gh rejects any others. */
function answerQuery(query: string) {
	const document = parse(query);
	type Data = Record<string, unknown>;
	const pick = (set: SelectionSetNode | undefined, data: Data): Data =>
		Object.assign(
			{},
			...(set?.selections ?? []).map((node) => {
				if (node.kind === Kind.FIELD) {
					const value = data[node.name.value] ?? null;
					const one = (item: unknown) =>
						item && typeof item === "object" && node.selectionSet
							? pick(node.selectionSet, item as Data)
							: item;
					return {
						[(node.alias ?? node.name).value]: Array.isArray(value)
							? value.map(one)
							: one(value),
					};
				}
				if (node.kind === Kind.INLINE_FRAGMENT)
					return pick(node.selectionSet, data);
				const fragment = document.definitions.find(
					(entry) =>
						entry.kind === Kind.FRAGMENT_DEFINITION &&
						entry.name.value === node.name.value,
				) as FragmentDefinitionNode;
				return pick(fragment.selectionSet, data);
			}),
		);
	const operation = document.definitions.find(
		(entry) => entry.kind === Kind.OPERATION_DEFINITION,
	) as OperationDefinitionNode;
	const changed = { pullRequest: PULL, issue: ISSUE };
	return pick(operation.selectionSet, {
		viewer: { login: "alice", id: "U_1" },
		repository: REPOSITORY,
		__type: { fields: [] },
		addComment: { commentEdge: { node: { url: `${PULL.url}#c1` } } },
		createPullRequest: changed,
		createIssue: changed,
		updateIssue: changed,
		closeIssue: changed,
	});
}

const answer = (request: Request) =>
	answerMachineGh(
		request,
		sources,
		async (token) => (token === TOKEN ? chat : null),
		undefined,
		github as typeof fetch,
	);

function ask(method: string, path: string, body?: unknown, headers = {}) {
	return answer(
		new Request(`https://edge.test${MACHINE_GH_ROUTE}${path}`, {
			method,
			headers: {
				authorization: `Bearer ${TOKEN}`,
				"x-ytimesy-gh-host": "api.github.com",
				...headers,
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		}),
	);
}
const message = async (response: Response) =>
	((await response.json()) as { message: string }).message;

beforeEach(() => {
	seen.length = 0;
	pushAllowed = false;
	onlyReads = false;
	live = true;
	connected = true;
});

describe("gh's requests at the edge", () => {
	it("arrive on a path that already reaches git's routes", () => {
		expect(isGitEdgePath(`${MACHINE_GH_ROUTE}/graphql`)).toBe(true);
	});

	it("need a live machine token, and only reach GitHub's API", async () => {
		expect(
			(await ask("GET", "/user", undefined, { authorization: "Bearer x" }))
				.status,
		).toBe(401);
		expect(
			await message(
				await ask("GET", "/user", undefined, {
					"x-ytimesy-gh-host": "uploads.github.com",
				}),
			),
		).toBe(GH_REFUSALS.host);
		live = false;
		expect((await ask("GET", "/repos/acme/app/pulls/5")).status).toBe(401);
		expect((await ask("GET", "/user")).status).toBe(401);
		expect(seen).toEqual([]);
	});

	it("say when GitHub is not connected", async () => {
		connected = false;
		expect(await message(await ask("GET", "/user"))).toContain("reconnect");
	});

	it("read with a token limited to the repository and change as the person", async () => {
		await ask("GET", "/repos/acme/app/pulls/5?x=1");
		await ask("POST", "/repos/acme/app/issues/5/comments", { body: "hi" });
		expect(seen).toEqual([
			{
				method: "GET",
				url: "https://api.github.com/repos/acme/app/pulls/5?x=1",
				token: `${APP}:app`,
				body: "",
			},
			{
				method: "POST",
				url: "https://api.github.com/repos/acme/app/issues/5/comments",
				token: PERSON,
				body: '{"body":"hi"}',
			},
		]);
	});

	it("never reach another repository, by name or by id", async () => {
		expect(await message(await ask("GET", "/repos/acme/secret/pulls"))).toBe(
			GH_REFUSALS.repository("acme/secret"),
		);
		expect(
			await message(
				await ask("POST", "/graphql", {
					query: '{repository(owner:"acme",name:"secret"){id}}',
				}),
			),
		).toBe(GH_REFUSALS.repository("acme/secret"));
		expect(seen).toEqual([]);
		for (const id of ["PR_9", "UNKNOWN"]) {
			const refused = await ask("POST", "/graphql", {
				query: "mutation($i:X!){closePullRequest(input:$i){clientMutationId}}",
				variables: { i: { pullRequestId: id } },
			});
			expect(refused.status).toBe(403);
		}
		expect(seen.every((call) => call.body.includes("nodes(ids:$ids)"))).toBe(
			true,
		);
	});

	it("search as the person with the project's token", async () => {
		await ask("GET", "/search/issues?q=author%3A%40me");
		expect(seen.at(-1)).toMatchObject({ token: `${APP}:app` });
		expect(new URL(seen.at(-1)?.url ?? "").searchParams.get("q")).toBe(
			"author:alice",
		);
	});

	it("merge only when the project allows pushes without asking", async () => {
		const merge = () =>
			ask("POST", "/graphql", {
				query: "mutation($i:X!){mergePullRequest(input:$i){clientMutationId}}",
				variables: { i: { pullRequestId: "PR_5" } },
			});
		expect(await message(await merge())).toBe(GH_REFUSALS.push);
		expect(
			await message(await ask("PUT", "/repos/acme/app/pulls/5/merge", {})),
		).toBe(GH_REFUSALS.push);
		expect(seen).toEqual([]);
		pushAllowed = true;
		expect((await merge()).status).toBe(200);
		expect(seen.at(-1)).toMatchObject({ token: PERSON });
	});

	it("change nothing for a read-only subagent", async () => {
		onlyReads = true;
		expect((await ask("GET", "/repos/acme/app/pulls/5")).status).toBe(200);
		expect(await message(await ask("POST", "/repos/acme/app/issues", {}))).toBe(
			GH_REFUSALS.reader,
		);
	});

	it("follow a download without the credential, and nothing else", async () => {
		const logs = await ask("GET", "/repos/acme/app/actions/runs/7/logs");
		expect(await logs.text()).toBe("LOG LINE");
		expect(seen.at(-1)?.token).toBe("");
		expect((await ask("GET", "/repos/acme/app/pulls/5/files")).status).toBe(
			502,
		);
		expect(seen.some((call) => call.url.includes("evil"))).toBe(false);
	});

	it("link the next page by name and pass no cookie or 401 on", async () => {
		const page = await ask("GET", "/repos/acme/app/commits");
		expect(page.headers.get("link")).toBe(
			'<https://api.github.com/repos/acme/app/commits?page=2>; rel="next"',
		);
		expect(page.headers.get("set-cookie")).toBeNull();
		expect((await ask("GET", "/repos/acme/app/labels")).status).toBe(403);
	});

	it("refuse a body that is too large", async () => {
		expect(
			(
				await ask("POST", "/repos/acme/app/issues", {
					body: "x".repeat(1_100_000),
				})
			).status,
		).toBe(413);
	});

	it("call the Worker's fetch the only way it allows", async () => {
		vi.stubGlobal("fetch", function (this: unknown, ...call: unknown[]) {
			if (this !== undefined && this !== globalThis)
				throw new TypeError("Illegal invocation");
			return github(...(call as Parameters<typeof github>));
		});
		const close = {
			query: "mutation($i:X!){closePullRequest(input:$i){clientMutationId}}",
			variables: { i: { pullRequestId: "PR_5" } },
		};
		const answered = await answerMachineGh(
			new Request(`https://edge.test${MACHINE_GH_ROUTE}/graphql`, {
				method: "POST",
				headers: {
					authorization: `Bearer ${TOKEN}`,
					"x-ytimesy-gh-host": "api.github.com",
				},
				body: JSON.stringify(close),
			}),
			sources,
			async () => chat,
		);
		vi.unstubAllGlobals();
		expect(answered.status).toBe(200);
	});

	it("log neither tokens nor what was asked", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const failed = await answerMachineGh(
			new Request(`https://edge.test${MACHINE_GH_ROUTE}/user`, {
				headers: {
					authorization: `Bearer ${TOKEN}`,
					"x-ytimesy-gh-host": "api.github.com",
				},
			}),
			sources,
			async () => chat,
			undefined,
			(async () => {
				throw new Error(`failed with ${PERSON}`);
			}) as typeof fetch,
		);
		expect(failed.status).toBe(503);
		expect((await failed.text()) + JSON.stringify(warn.mock.calls)).not.toMatch(
			/ghu_|ygm_/,
		);
		warn.mockRestore();
	});
});

const hasGh = spawnSync("gh", ["--version"]).status === 0;

/** The real gh and git with the real machine setup; only GitHub is played. */
describe.skipIf(!hasGh && !process.env.CI)("the real gh on a machine", () => {
	const root = mkdtempSync(join(tmpdir(), "ygh-"));
	const home = join(root, "home");
	const work = join(root, "work");
	const bin = join(root, "bin");
	const env = {
		PATH: `${bin}:${process.env.PATH}`,
		HOME: home,
		GIT_CONFIG_NOSYSTEM: "1",
		TMPDIR: root,
	};
	let server: Server;

	function gh(args: string[], extra: Record<string, string> = {}) {
		return new Promise<{ status: number | null; out: string }>(
			(resolve, reject) => {
				const child = spawn("gh", args, {
					cwd: work,
					env: { ...env, ...extra },
				});
				let out = "";
				child.stdout.on("data", (chunk) => {
					out += chunk;
				});
				child.stderr.on("data", (chunk) => {
					out += chunk;
				});
				child.on("error", reject);
				child.on("close", (status) => {
					expect(out).not.toMatch(/ghu_|ghs_|ygm_/);
					resolve({ status, out });
				});
			},
		);
	}

	beforeAll(async () => {
		for (const folder of [home, work, bin]) mkdirSync(folder);
		server = createServer(async (incoming, outgoing) => {
			const bodyless = incoming.method === "GET" || incoming.method === "HEAD";
			const response = await answer(
				new Request(`http://${incoming.headers.host}${incoming.url}`, {
					method: incoming.method,
					headers: incoming.headers as Record<string, string>,
					body: bodyless
						? undefined
						: (Readable.toWeb(incoming) as unknown as BodyInit),
					duplex: "half",
				} as RequestInit),
			);
			outgoing.writeHead(response.status, Object.fromEntries(response.headers));
			outgoing.end(Buffer.from(await response.arrayBuffer()));
		});
		await new Promise<void>((resolve) =>
			server.listen(0, "127.0.0.1", resolve),
		);
		const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		const setup = spawnSync(
			"sh",
			[
				"-c",
				machineGitSetupScript({
					origin,
					holder: SESSION,
					token: TOKEN,
					ghLinkDirectory: bin,
				}),
			],
			{ env, encoding: "utf8" },
		);
		expect(setup.stderr).toBe("");
		expect(setup.status).toBe(0);
		execFileSync("git", ["init", "-q", "-b", "fix", work], { env });
		execFileSync(
			"git",
			[
				"-C",
				work,
				"remote",
				"add",
				"origin",
				"https://github.com/acme/app.git",
			],
			{ env },
		);
	});
	afterAll(async () => {
		await new Promise((resolve) => server?.close(resolve));
		rmSync(root, { recursive: true, force: true });
	});

	it("lists and views pull requests, finding the repository from the checkout", async () => {
		expect(await gh(["pr", "list"])).toMatchObject({
			status: 0,
			out: expect.stringContaining("Fix the thing"),
		});
		expect(await gh(["pr", "view", "5"])).toMatchObject({
			status: 0,
			out: expect.stringContaining("The body"),
		});
		expect(seen.every((call) => call.token === `${APP}:app`)).toBe(true);
	});

	it("comments and closes as the person", async () => {
		expect(await gh(["pr", "comment", "5", "-b", "hi"])).toMatchObject({
			status: 0,
			out: expect.stringContaining("#c1"),
		});
		expect(seen.at(-1)).toMatchObject({
			token: PERSON,
			body: expect.stringContaining("addComment"),
		});
		expect(await gh(["pr", "close", "5"])).toMatchObject({ status: 0 });
		expect(seen.at(-1)).toMatchObject({
			token: PERSON,
			body: expect.stringContaining("closePullRequest"),
		});
	});

	it.each([
		["createPullRequest", "pr create --head new --base main -t Title -b Body"],
		["updatePullRequest", "pr edit 5 --title New"],
		["addLabelsToLabelable", "pr edit 5 --add-label bug"],
		["convertPullRequestToDraft", "pr ready 5 --undo"],
		["addPullRequestReview", "pr review 5 --comment -b Looks-good"],
		["createIssue", "issue create -t Title -b Body"],
		["closeIssue", "issue close 6"],
		["addComment", "issue comment 6 -b hi"],
	])("does %s with gh %s", async (name, command) => {
		const done = await gh(command.split(" "));
		expect(done.out).not.toMatch(/error|failed|GraphQL/i);
		expect(done.status).toBe(0);
		expect(
			seen.filter((call) => call.token === PERSON).map((call) => call.body),
		).toContainEqual(expect.stringContaining(name));
	});

	it("passes gh api through, output and exit code", async () => {
		expect(await gh(["api", "user", "-q", ".login"])).toEqual({
			status: 0,
			out: "alice\n",
		});
		expect(await gh(["api", "repos/acme/app/actions/runs/7/logs"])).toEqual({
			status: 0,
			out: "LOG LINE",
		});
	});

	it("prints why something is refused", async () => {
		const secret = await gh([
			"api",
			"-X",
			"PUT",
			"repos/acme/app/actions/secrets/KEY",
		]);
		expect(secret.status).not.toBe(0);
		expect(secret.out).toContain(GH_REFUSALS.settings);
		const merge = await gh(["pr", "merge", "5", "--squash"]);
		expect(merge.status).not.toBe(0);
		expect(merge.out).toContain("request_push_approval");
		const other = await gh(["pr", "list", "-R", "acme/secret"]);
		expect(other.status).not.toBe(0);
		expect(other.out).toContain("not one of this project's repositories");
		expect(
			seen.some(
				(call) =>
					call.url.includes("secret") || call.body.includes("mergePullRequest"),
			),
		).toBe(false);
	});

	it("keeps git's own credential helper when gh runs git, and a gh someone installed", () => {
		const shim = join(root, "shim");
		mkdirSync(shim);
		symlinkSync(join(home, ".ytimesy-git", "gh"), join(shim, "git"));
		const helpers = spawnSync(
			join(shim, "git"),
			[
				"-c",
				"credential.helper=",
				"-c",
				"credential.helper=!gh auth",
				"-c",
				"a.b=c",
				"config",
				"--get-regexp",
				"^(credential|a)[.]",
			],
			{ env, cwd: work, encoding: "utf8" },
		).stdout;
		expect(helpers).toContain(".ytimesy-git/credential-helper");
		expect(helpers).toContain("a.b c");
		expect(helpers).not.toContain("gh auth");

		writeFileSync(join(shim, "gh"), "mine");
		spawnSync(
			"sh",
			[
				"-c",
				machineGitSetupScript({
					origin: "https://edge.test",
					holder: SESSION,
					token: TOKEN,
					ghLinkDirectory: shim,
				}),
			],
			{ env: { ...env, HOME: shim } },
		);
		expect(readFileSync(join(shim, "gh"), "utf8")).toBe("mine");
	});

	it("leaves nothing behind, and is the plain gh again without a token", async () => {
		await gh(["pr", "list"]);
		expect(
			readdirSync(root).filter((name) => name.startsWith("ytimesy-gh-")),
		).toEqual([]);
		seen.length = 0;
		const own = await gh(["auth", "status"], {
			GH_TOKEN: "",
			GH_CONFIG_DIR: join(home, "none"),
		});
		expect(own.out).toContain("alice");
		spawnSync("sh", ["-c", machineGitReleaseScript(SESSION)], { env });
		const after = await gh(["auth", "status"], {
			GH_CONFIG_DIR: join(home, "none"),
		});
		expect(after.status).not.toBe(0);
		expect(after.out).toContain("not logged in");
		expect(existsSync(join(bin, "gh"))).toBe(true);
	});
});
