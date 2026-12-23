import { Effect } from "effect";
import { beforeEach, expect, it, vi } from "vitest";
import type { AgentSessionRecord } from "../adapters/agent-sessions";
import type { PushRequestRecord } from "../adapters/git-push-requests";
import { startFreshMachineInstall } from "./fresh-machine-setup";
import { publishProject } from "./publication";
import { pushApprovalDependencies } from "./push-approval";
import { listWorkspaceExplorer } from "./workspace-explorer";
import type { WorkspaceMachines } from "./workspace-machines";

/**
 * A chat on a workspace host: its first repository is in /workspace, the
 * others in its user's home folder, and no Freestyle machine or project
 * template is involved. The folders themselves are proven against the host's
 * image in two-repositories.container.test.ts.
 */
const VM = "ytimesy-ag-0123456789abcdef";
const world = vi.hoisted(() => ({
	commands: [] as string[],
	push: vi.fn(),
	pull: vi.fn(),
	workspace: null as unknown,
	provider: "ec2" as "ec2" | "freestyle",
	cwd: "/workspace",
	home: "/home/agent",
}));

const machines = {
	ensureRunning: async (id: string) => id,
	isRunning: async () => true,
	exec: async (id: string, command: string) => {
		expect(id).toBe(VM);
		world.commands.push(command);
		return {
			exitCode: 0,
			stdout: command.includes("printf '%s' \"${HOME") ? world.home : "",
			stderr: "",
		};
	},
	readTextFile: async (_id: string, path: string) =>
		path === "/tmp/ytimesy-project-cwd" ? `${world.cwd}\n` : null,
	writeTextFile: async () => undefined,
} as unknown as WorkspaceMachines;

const repo = (name: string, repositoryId: number) => ({
	fullName: `acme/${name}`,
	repositoryId,
	installationId: 2,
	branch: "main",
});
vi.mock("../adapters/freestyle/live", () => ({
	workspaceMachinesFromEnv: () => machines,
}));
vi.mock("../adapters/projects", () => ({
	projectForOwner: async () => ({
		id: "project",
		...repo("app", 1),
		repositories: [repo("app", 1), repo("docs", 2)],
	}),
}));
vi.mock("../adapters/workspaces", () => ({
	readyWorkspaceForOwner: async () => world.workspace,
}));
vi.mock("./agent-session-machine", () => ({
	peekAgentSessionMachine: async () => ({
		providerRef: VM,
		session: chat(),
	}),
}));
vi.mock("../auth/github-connection", () => ({
	githubAccessToken: async () => "token",
}));
vi.mock("../adapters/github/commit-identity", () => ({
	githubCommitIdentityForToken: async () => null,
}));
vi.mock("../adapters/github", () => ({
	authorizedRepository: async (_t: string, _i: number, id: number) => ({
		fullName: id === 1 ? "acme/app" : "acme/docs",
		defaultBranch: "main",
	}),
	compareBranchAhead: async () => 1,
	branchHasCommitsBeyond: async () => false,
	repositoryBranchSha: async () => null,
}));
vi.mock("../adapters/github/git-broker", () => ({
	pushBrokeredRepository: world.push,
}));
vi.mock("../adapters/github/app-pull-request", () => ({
	ensureAppDraftPullRequest: world.pull,
}));
vi.mock("../adapters/analytics", () => ({
	captureServerAnalytics: async () => undefined,
}));
vi.mock("../adapters/environment-recipes", () => ({
	latestEnvironmentRecipes: async () => new Map(),
}));
vi.mock("../adapters/setup-catch-up", () => ({
	takeFreshInstallStart: async () => true,
	takeSetupCatchUp: async () => false,
	finishSetupCatchUp: async () => undefined,
}));

function chat() {
	return {
		id: "6c4d0b51-1c6f-4e4b-8b62-3a8e7a2f9d22",
		userId: "user",
		projectId: "project",
		providerRef: VM,
		machineProvider: world.provider,
		parentSessionId: null,
		agentRole: null,
		turnStatus: "idle",
		workingBranch: "ytimesy/work",
		baseBranch: "main",
	} as unknown as AgentSessionRecord;
}

beforeEach(() => {
	world.commands.length = 0;
	world.push.mockReset();
	world.push.mockResolvedValue(undefined);
	world.pull.mockReset();
	world.pull.mockResolvedValue({ url: "https://github.com/pull/1", number: 1 });
	world.workspace = null;
	world.provider = "ec2";
	world.cwd = "/workspace";
	world.home = "/home/agent";
});

const publish = (repositoryFullName: string) =>
	Effect.runPromise(
		publishProject("user", {
			projectId: "project",
			sessionId: chat().id,
			repositoryFullName,
			title: "Ship it",
		}),
	);

it.each([
	["acme/app", "/workspace"],
	["acme/docs", "/home/agent/docs"],
])(
	"publishes %s of a host chat from %s, with no project template",
	async (repository, directory) => {
		await expect(publish(repository)).resolves.toMatchObject({ number: 1 });
		expect(world.commands.join("\n")).toContain(directory);
		expect(world.push.mock.calls[0][1]).toMatchObject({ directory });
	},
);

it("publishes a chat on a Freestyle machine from the folder the machine names", async () => {
	world.provider = "freestyle";
	world.cwd = "/home/ubuntu/app";
	world.workspace = { id: "w", status: "ready", providerRef: "template" };
	await publish("acme/app");
	await publish("acme/docs");
	expect(world.push.mock.calls.map((call) => call[1].directory)).toEqual([
		"/home/ubuntu/app",
		"/home/ubuntu/docs",
	]);
});

it.each([
	["app", "/workspace"],
	["docs", "/home/agent/docs"],
])(
	"an approved push of %s runs on the host, in %s",
	async (name, directory) => {
		const workspace = await pushApprovalDependencies.workspace(chat(), {
			projectId: "project",
			owner: "Acme",
			name,
		} as PushRequestRecord);
		expect(workspace?.directory).toBe(directory);
		await workspace?.host.exec("git status", 1_000);
		expect(world.commands.at(-1)).toContain("git status");
	},
);

it("has no workspace for an approved push of a repository the project no longer has", async () => {
	expect(
		await pushApprovalDependencies.workspace(chat(), {
			projectId: "project",
			owner: "acme",
			name: "gone",
		} as PushRequestRecord),
	).toBeNull();
});

it("Files lists both repositories of a host chat where they are", async () => {
	await Effect.runPromise(
		listWorkspaceExplorer(machines, { userId: "user", projectId: "project" }),
	);
	const listed = world.commands.join("\n");
	expect(listed).toContain("/workspace");
	expect(listed).toContain("/home/agent/docs");
	expect(listed).not.toContain("'/docs'");
});

it("the first install on a host looks for each repository where it is", async () => {
	await startFreshMachineInstall(
		{ machines, vm: VM as never },
		{ userId: "user", projectId: "project", sessionId: "chat" },
	);
	const listed = world.commands.filter((command) => command.startsWith("ls"));
	expect(listed).toHaveLength(2);
	expect(listed[0]).toContain("ls -1 '/workspace'");
	expect(listed[1]).toContain("ls -1 '/home/agent/docs'");
});
