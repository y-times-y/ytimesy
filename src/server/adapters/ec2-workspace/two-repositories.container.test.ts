import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { providerHome } from "#/domain/checkpoint-paths";
import type { WorkspaceId } from "#/domain/ids";
import { SessionItemId } from "#/domain/ids";
import { posixShellCommand } from "#/domain/posix-command";
import { ensureProjectCheckout } from "#/server/services/project-workspace";
import { publishProject } from "#/server/services/publication";
import {
	pushApprovalDependencies,
	pushFreshnessCommand,
} from "#/server/services/push-approval";
import { commitCompletedSessionTurn } from "#/server/services/turn-commit";
import type { AgentSessionRecord } from "../agent-sessions";
import type { PushRequestRecord } from "../git-push-requests";
import { createEc2WorkspaceMachines } from "./client";

/**
 * A project with two repositories on a workspace host: clone, commit and push
 * with the real host server, its own image (infra/workspace-host/Dockerfile)
 * and real git against local remotes. Twice a folder was taken for granted
 * (2026-12-23), and a unit test repeated the wrong one; here the machine says.
 * Needs Docker:
 * WORKSPACE_HOST_INTEGRATION=1 npx vitest run src/server/adapters/ec2-workspace/two-repositories.container.test.ts
 */
const enabled = process.env.WORKSPACE_HOST_INTEGRATION === "1";

const BRANCH = "ytimesy/two-repositories";
const repo = (name: string, repositoryId: number) => ({
	fullName: `acme/${name}`,
	repositoryId,
	installationId: 2,
	branch: "main",
});
const pulls = vi.hoisted(() => vi.fn());
const chat = vi.hoisted(() => ({
	current: null as null | { providerRef: string },
	machines: null as unknown,
}));
vi.mock("../github/installation-token", () => ({
	githubInstallationAccessToken: async () => "local-only",
}));
vi.mock("../projects", () => ({
	listProjects: async () => [],
	projectForOwner: async () => ({
		id: "project",
		...repo("app", 1),
		repositories: [repo("app", 1), repo("docs", 2)],
	}),
}));
vi.mock("../../auth/github-connection", () => ({
	githubAccessToken: async () => "local-only",
}));
vi.mock("#/server/services/managed-git-author", () => ({
	managedGitAuthorForUser: async () => null,
}));
vi.mock("../github/commit-identity", () => ({
	githubCommitIdentityForToken: async () => null,
}));
vi.mock("../github", () => ({
	authorizedRepository: async (_token: string, _i: number, id: number) => ({
		fullName: id === 1 ? "acme/app" : "acme/docs",
		defaultBranch: "main",
	}),
	branchHasCommitsBeyond: async () => false,
	repositoryBranchSha: async () => null,
	compareBranchAhead: async () => 1,
	findOpenPullRequest: async () => null,
	repositoryFileAtCommit: async () => null,
}));
vi.mock("../github/app-pull-request", () => ({
	ensureAppDraftPullRequest: pulls,
}));
vi.mock("../workspaces", () => ({ readyWorkspaceForOwner: async () => null }));
vi.mock("../analytics", () => ({
	captureServerAnalytics: async () => undefined,
}));
vi.mock("#/server/services/agent-session-machine", () => ({
	peekAgentSessionMachine: async () => ({
		providerRef: chat.current?.providerRef,
		session: chat.current,
	}),
}));
vi.mock("../freestyle/live", () => ({
	workspaceMachinesFromEnv: () => chat.machines,
}));
vi.mock("../dev-eval-users", () => ({ isDevEvalUser: async () => false }));
vi.mock("../harness-evaluation", () => ({
	evaluationRunForTask: async () => null,
}));
vi.mock("../environment-setup-chats", () => ({
	isEnvironmentSetupChat: async () => false,
}));
vi.mock("#/server/services/pr-evidence-job", () => ({
	queuePullRequestEvidence: async () => undefined,
}));
vi.mock("#/server/services/agent-captures", () => ({
	collectAgentCaptures: async () => undefined,
	agentCapturesPullRequestSection: async () => null,
	withAgentCapturesSection: (body: string) => body,
}));

type Docker = (
	args: string[],
) => Promise<{ exitCode: number | null; stdout: Buffer; stderr: Buffer }>;

describe.skipIf(!enabled)(
	"a two-repository project in the workspace host's own image",
	() => {
		const pair = generateKeyPairSync("ed25519");
		const suffix = randomBytes(8).toString("hex");
		const vm = `ytimesy-ag-${suffix}` as WorkspaceId;
		const realPath = process.env.PATH;
		let base: string;
		let server: Server;
		let docker: Docker;
		let ec2: ReturnType<typeof createEc2WorkspaceMachines>;
		const git = (cwd: string, ...args: string[]) =>
			execFileSync("git", args, {
				cwd,
				encoding: "utf8",
				env: {
					...process.env,
					PATH: realPath,
					GIT_CONFIG_GLOBAL: "/dev/null",
					GIT_AUTHOR_NAME: "Ada",
					GIT_AUTHOR_EMAIL: "ada@example.com",
					GIT_COMMITTER_NAME: "Ada",
					GIT_COMMITTER_EMAIL: "ada@example.com",
				},
			}).trim();
		const remote = (name: string) =>
			path.join(base, "remotes/acme", `${name}.git`);
		const run = async (command: string) => {
			const result = await ec2.exec(vm, command, 60_000);
			if (result.exitCode !== 0)
				throw new Error(result.stderr || result.stdout);
			return result.stdout.trim();
		};
		const inDocker = async (args: string[]) => {
			const result = await docker(args);
			if (result.exitCode !== 0) throw new Error(result.stderr.toString());
		};

		beforeAll(async () => {
			base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yt-two-")));
			for (const name of ["app", "docs"]) {
				const seed = path.join(base, name);
				fs.mkdirSync(seed);
				git(seed, "init", "--quiet", "-b", "main");
				fs.writeFileSync(path.join(seed, "README.md"), `# ${name}\n`);
				git(seed, "add", ".");
				git(seed, "commit", "--quiet", "-m", "first");
				fs.mkdirSync(path.dirname(remote(name)), { recursive: true });
				git(base, "clone", "--quiet", "--bare", seed, remote(name));
			}
			// The server's own git reaches these folders where it asks for GitHub.
			const bin = path.join(base, "bin");
			fs.mkdirSync(bin);
			const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
			fs.writeFileSync(
				path.join(bin, "git"),
				`#!/bin/sh\nexec '${real}' -c 'url.file://${base}/remotes/.insteadOf=https://github.com/' "$@"\n`,
				{ mode: 0o755 },
			);
			process.env.PATH = `${bin}:${realPath}`;

			const directory = path.resolve("infra/workspace-host");
			const load = (file: string) =>
				import(/* @vite-ignore */ path.join(directory, file));
			const backend = await load("docker.mjs");
			const { createWorkspaces } = await load("workspaces.mjs");
			const { createWorkspaceHostServer } = await load("server.mjs");
			docker = backend.dockerCli;
			await backend.ensureBaseImage(docker, { directory });
			const runtime = await backend.detectRuntime(docker);
			server = createWorkspaceHostServer({
				publicKey: pair.publicKey
					.export({ format: "der", type: "spki" })
					.toString("base64"),
				workspaces: createWorkspaces({ runtime, capacity: 3 }),
			});
			server.listen(0, "127.0.0.1");
			await once(server, "listening");
			ec2 = createEc2WorkspaceMachines({
				hosts: [`http://127.0.0.1:${(server.address() as AddressInfo).port}`],
				signingKey: pair.privateKey
					.export({ format: "der", type: "pkcs8" })
					.toString("base64"),
			});
			await ec2.createWorkspace({
				id: vm,
				cpu: 2,
				memoryMiB: 2048,
				diskMiB: 10_240,
			});

			// The host's own checkout script, against a copy of the first remote.
			const container = backend.containerName(vm);
			await inDocker([
				"cp",
				path.join(base, "remotes"),
				`${container}:/tmp/remotes`,
			]);
			await inDocker([
				"exec",
				"--user",
				"0",
				container,
				"chown",
				"-R",
				"agent:agent",
				"/tmp/remotes",
			]);
			await run(
				"git config --global url.file:///tmp/remotes/.insteadOf https://github.com/",
			);
			await inDocker(
				backend.checkoutArgs(vm, {
					url: "https://github.com/acme/app.git",
					ref: "main",
				}),
			);
			await run(
				"git config --global --unset url.file:///tmp/remotes/.insteadOf",
			);
		}, 600_000);

		afterAll(async () => {
			process.env.PATH = realPath;
			await ec2?.destroy(vm).catch(() => undefined);
			server?.close();
			if (base) fs.rmSync(base, { recursive: true, force: true });
		}, 60_000);

		const session = () =>
			({
				id: "chat-two",
				userId: "user",
				projectId: "project",
				providerRef: vm,
				machineProvider: "ec2",
				parentSessionId: null,
				agentRole: null,
				title: "Two repositories",
				workingBranch: BRANCH,
				baseBranch: "main",
			}) as unknown as AgentSessionRecord;
		const turn = (id: string) =>
			commitCompletedSessionTurn(
				session(),
				[
					{
						kind: "userMessage",
						id: SessionItemId(id),
						text: "Change both",
						timing: { startedAt: ++started },
					},
				],
				{
					exec: (ref, argv, _env, timeout) =>
						ec2.exec(ref as WorkspaceId, posixShellCommand(argv), timeout),
					readTextFile: (ref, file) =>
						ec2.readTextFile(ref as WorkspaceId, file),
					writeTextFile: (ref, file, text) =>
						ec2.writeTextFile(ref as WorkspaceId, file, text),
				},
			);
		const pushed = (name: string, file: string) => {
			try {
				return git(remote(name), "show", `${BRANCH}:${file}`);
			} catch {
				return null;
			}
		};
		const places: Record<string, string> = {};
		let started = 100;

		it("clones both; the machine says where", async () => {
			const checkout = (name: string) => ({
				userId: "user",
				projectId: "project",
				owner: "acme",
				name,
				folder: name,
				fullName: `acme/${name}`,
				branch: "main",
				workingBranch: BRANCH,
				installationId: "2",
			});
			expect(
				await Effect.runPromise(
					ensureProjectCheckout(
						ec2,
						vm,
						{ ...checkout("app"), additionalRepositories: [checkout("docs")] },
						"ec2",
					),
				),
			).toBe("/workspace");
			// Found by looking, not by a folder this test knows.
			const found = await run(
				"find / -name README.md -not -path '/proc/*' -not -path '/usr/*' 2>/dev/null | xargs grep -lE '^# (app|docs)$'",
			);
			for (const file of found.split("\n"))
				places[await run(`sed -n 's/^# //p' ${file}`)] = path.dirname(file);
			expect(Object.keys(places).sort()).toEqual(["app", "docs"]);
			// The folder names kept for a machine that cannot be asked are the real ones.
			expect(providerHome("ec2")).toBe(await run(`printf '%s' "$HOME"`));
		}, 120_000);

		it("commits and pushes both", async () => {
			pulls.mockImplementation(async (_id, fullName) => ({
				url: `https://github.com/${fullName}/pull/1`,
				number: 1,
				draft: true,
				created: true,
			}));
			await run(
				`echo one > ${places.app}/work.txt; echo one > ${places.docs}/work.txt`,
			);
			const outcome = await turn("turn-1");
			expect(outcome?.notice).toBeUndefined();
			expect(pushed("app", "work.txt")).toBe("one");
			expect(pushed("docs", "work.txt")).toBe("one");
			expect(outcome?.publication?.pullRequestUrl).toBe(
				"https://github.com/acme/app/pull/1",
			);
		}, 120_000);

		it("one repository in the middle of a merge does not keep the other's work back", async () => {
			await run(
				`echo two > ${places.app}/work.txt; echo two > ${places.docs}/work.txt; git -C ${places.docs} rev-parse HEAD > ${places.docs}/.git/MERGE_HEAD`,
			);
			const outcome = await turn("turn-2");
			expect(outcome?.notice).toContain("acme/docs");
			expect(outcome?.notice).not.toContain("acme/app");
			expect(pushed("app", "work.txt")).toBe("two");
			expect(pushed("docs", "work.txt")).toBe("one");
			// Its own work is kept, and goes with the next turn.
			await run(`rm ${places.docs}/.git/MERGE_HEAD`);
			expect((await turn("turn-3"))?.notice).toBeUndefined();
			expect(pushed("docs", "work.txt")).toBe("two");
		}, 120_000);

		it("publishing by hand commits and pushes each repository from where it is", async () => {
			chat.current = session() as never;
			chat.machines = ec2;
			await run(
				`echo four > ${places.app}/work.txt; echo four > ${places.docs}/work.txt`,
			);
			for (const name of ["app", "docs"]) {
				const { head } = await Effect.runPromise(
					publishProject("user", {
						projectId: "project",
						sessionId: "chat-two",
						repositoryFullName: `acme/${name}`,
						title: "By hand",
					}),
				);
				expect([name, git(remote(name), "show", `${head}:work.txt`)]).toEqual([
					name,
					"four",
				]);
			}
		}, 120_000);

		it("an approved push finds its commit in either repository", async () => {
			chat.machines = ec2;
			for (const name of ["app", "docs"]) {
				const commit = await run(`git -C ${places[name]} rev-parse HEAD`);
				const workspace = await pushApprovalDependencies.workspace(session(), {
					projectId: "project",
					owner: "acme",
					name,
				} as PushRequestRecord);
				expect(workspace?.directory).toBe(places[name]);
				const verdict = await workspace?.host.exec(
					pushFreshnessCommand({
						directory: workspace.directory,
						commit,
						remote: await run(`git -C ${places[name]} rev-parse HEAD~1`),
					}),
					30_000,
				);
				expect(verdict?.stdout.trim()).toBe("fresh");
			}
		}, 120_000);
	},
);
