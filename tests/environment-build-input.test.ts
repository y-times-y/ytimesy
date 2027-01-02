import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resolveEnvironmentBuildInput } from "../src/server/services/environment-build";

const fixture = vi.hoisted(() => ({
	previousHash: "",
	sha: "a".repeat(40),
	secretVersion: 1,
	snapshot: true,
	webName: "org/web",
	lastFailedAt: null as Date | null,
	followed: [] as unknown[],
}));
vi.mock("../src/server/adapters/database", () => ({
	database: () => ({
		query: async (sql: string) => ({
			rows: [
				{
					input_hash: fixture.previousHash,
					...(sql.includes("select status") && fixture.lastFailedAt
						? { status: "failed", created_at: fixture.lastFailedAt }
						: {}),
				},
			],
		}),
	}),
}));
vi.mock("../src/server/adapters/workspaces", () => ({
	workspaceById: async () => ({
		id: "workspace",
		userId: "alice",
		projectId: "project",
		templateSnapshotId: "snapshot",
	}),
}));
vi.mock("../src/server/adapters/projects", () => ({
	followRepository: async (...args: unknown[]) => {
		fixture.followed.push(args);
	},
	projectForOwner: async () => ({
		id: "project",
		name: "App",
		repositories: [
			{
				fullName: "org/web",
				branch: "main",
				installationId: 1,
				repositoryId: 1,
			},
			{
				fullName: "org/api",
				branch: "main",
				installationId: 1,
				repositoryId: 2,
			},
		],
	}),
}));
vi.mock("../src/server/auth/github-connection", () => ({
	githubAccessToken: async () => "fixture-token",
}));
vi.mock("../src/server/adapters/github", () => ({
	locateRepository: async (
		_token: string,
		_installation: number,
		id: number,
	) => ({
		fullName: id === 1 ? fixture.webName : "org/api",
		installationId: 1,
		defaultBranch: "main",
	}),
	repositoryBranchSha: async (_token: string, name: string) =>
		name === "org/api" ? fixture.sha : "a".repeat(40),
}));
vi.mock("../src/server/adapters/project-secrets", () => ({
	loadProjectSecretsForOwner: async () => [
		{
			id: "secret",
			name: "PACKAGE_TOKEN",
			encrypted: { ciphertext: `encrypted-${fixture.secretVersion}` },
		},
	],
}));
vi.mock("../src/server/records/tools-snapshot-store", () => ({
	readToolsSnapshotId: async () => "stored-tools",
}));
vi.mock("../src/server/adapters/freestyle/workspace-runtime", () => ({
	workspaceRuntimeFromEnv: () => ({
		snapshotExists: async () => fixture.snapshot,
	}),
}));

beforeEach(() => {
	fixture.previousHash = "";
	fixture.sha = "a".repeat(40);
	fixture.secretVersion = 1;
	fixture.snapshot = true;
	fixture.webName = "org/web";
	fixture.lastFailedAt = null;
	fixture.followed = [];
	vi.stubEnv("YTIMESY_TOOLS_SNAPSHOT_ID", "");
});
afterEach(() => vi.unstubAllEnvs());

it("uses only the tools image and keeps credentials out of persisted inputs", async () => {
	const input = await resolveEnvironmentBuildInput("workspace", false);
	expect(input?.baseSnapshotId).toBe("stored-tools");
	expect(input?.repositories).toHaveLength(2);
	expect(JSON.stringify(input)).not.toMatch(/fixture-token|encrypted-1/);
	vi.stubEnv("YTIMESY_TOOLS_SNAPSHOT_ID", "pinned-tools");
	expect(
		(await resolveEnvironmentBuildInput("workspace", false))?.baseSnapshotId,
	).toBe("pinned-tools");
});

it("skips unchanged preparation only while the private snapshot still exists", async () => {
	const input = await resolveEnvironmentBuildInput("workspace", false);
	expect(input).not.toBeNull();
	fixture.previousHash = input?.inputHash ?? "";
	expect(await resolveEnvironmentBuildInput("workspace", false)).toBeNull();
	expect(await resolveEnvironmentBuildInput("workspace", true)).not.toBeNull();
	fixture.snapshot = false;
	expect(await resolveEnvironmentBuildInput("workspace", false)).not.toBeNull();
});

it("invalidates a cached build when a secondary repository or secret changes", async () => {
	const input = await resolveEnvironmentBuildInput("workspace", false);
	expect(input).not.toBeNull();
	fixture.previousHash = input?.inputHash ?? "";
	fixture.sha = "b".repeat(40);
	expect(await resolveEnvironmentBuildInput("workspace", false)).not.toBeNull();
	fixture.sha = "a".repeat(40);
	fixture.secretVersion = 2;
	expect(await resolveEnvironmentBuildInput("workspace", false)).not.toBeNull();
});

it("follows a repository renamed on GitHub and keeps its folder on the machines", async () => {
	fixture.webName = "org/site";
	const input = await resolveEnvironmentBuildInput("workspace", false);
	expect(input?.repositories[0]).toMatchObject({
		fullName: "org/site",
		folder: "web",
	});
	expect(input?.repositories[1]).not.toHaveProperty("folder");
	expect(fixture.followed[0]).toMatchObject([
		"alice",
		"project",
		{ repositoryId: 1, fullName: "org/web" },
		{ fullName: "org/site" },
	]);
});

it("retries the same failing inputs once a day by itself, and at once when asked to", async () => {
	fixture.snapshot = false;
	const input = await resolveEnvironmentBuildInput("workspace", false);
	fixture.previousHash = input?.inputHash ?? "";
	fixture.lastFailedAt = new Date(Date.now() - 6 * 3_600_000);
	expect(await resolveEnvironmentBuildInput("workspace", false)).toBeNull();
	expect(await resolveEnvironmentBuildInput("workspace", true)).not.toBeNull();
	fixture.lastFailedAt = new Date(Date.now() - 25 * 3_600_000);
	expect(await resolveEnvironmentBuildInput("workspace", false)).not.toBeNull();
});
