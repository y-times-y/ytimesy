import { beforeEach, expect, it, vi } from "vitest";
import { environmentRecipe } from "#/domain/project-environment";
import type { WorkspaceRuntime } from "../adapters/workspace-runtime";
import {
	type EnvironmentBuildInput,
	environmentInputHash,
	incrementalBase,
	prepareEnvironmentRepositories,
} from "./environment-build";

const broker = vi.hoisted(() => ({
	receive: vi.fn(async (): Promise<string> => "updated"),
}));
const install = vi.hoisted(() =>
	vi.fn(async (_input: { command: string }) => {}),
);
const checkout = vi.hoisted(() => vi.fn(async () => "/home/ubuntu/web"));

vi.mock("../adapters/database", () => ({
	database: () => ({ query: async () => ({ rows: [], rowCount: 0 }) }),
}));
vi.mock("../adapters/workspaces", () => ({
	recordWorkspaceEvent: async () => {},
	saveWorkspaceStatus: async () => {},
	workspaceById: async () => null,
}));
vi.mock("../adapters/github/git-broker", () => ({
	receiveBrokeredRepository: broker.receive,
}));
vi.mock("./environment-repair", async (importOriginal) => ({
	...(await importOriginal<typeof import("./environment-repair")>()),
	installWithEnvironmentRepair: install,
}));
vi.mock("./prepare-project-checkout", () => ({
	prepareProjectCheckout: checkout,
}));
vi.mock("./project-secrets", () => ({
	loadProjectSecretEnvironment: async () => ({}),
}));
vi.mock("../adapters/project-secrets", () => ({
	loadProjectSecretsForOwner: async () => [],
}));

const from = "a".repeat(40);
const to = "b".repeat(40);
const input: EnvironmentBuildInput = {
	workspaceId: "workspace",
	userId: "alice",
	projectId: "project",
	// sha256("[]"): the secret revision of a project without secrets.
	secretRevision:
		"4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945",
	inputHash: "hash",
	baseSnapshotId: "tools",
	repositories: [
		{
			repositoryId: 1,
			installationId: 1,
			fullName: "org/web",
			branch: "main",
			commit: to,
		},
	],
	incremental: { snapshotId: "template", commits: { "1": from } },
};

/** A VM whose checkout moves from `from` to `to` and whose diff lists `changed`. */
function runtime(changed: string[], startAt = from) {
	let head = startAt;
	const commands: string[] = [];
	broker.receive.mockImplementation(async () => {
		head = to;
		return "updated";
	});
	const exec = vi.fn(async (_vm: string, argv: string[]) => {
		const command = argv.at(-1) ?? "";
		commands.push(command);
		const ok = (stdout = "") => ({ exitCode: 0, stdout, stderr: "" });
		if (command.includes("rev-parse HEAD")) return ok(head);
		if (command.includes("diff --name-only")) return ok(changed.join("\n"));
		if (command.startsWith("ls -1")) return ok("package.json\npnpm-lock.yaml");
		if (command.startsWith("cat ")) return ok('{"scripts":{}}');
		if (command.startsWith("printf")) return ok("/home/ubuntu");
		return ok();
	});
	return {
		commands,
		runtime: {
			exec,
			writeTextFile: async () => {},
		} as unknown as WorkspaceRuntime,
	};
}

beforeEach(() => {
	install.mockClear();
	checkout.mockClear();
	broker.receive.mockClear();
});

it("reuses installed dependencies when only source files changed", async () => {
	const vm = runtime(["src/app.ts"]);
	await prepareEnvironmentRepositories(input, "vm", vm.runtime);
	expect(broker.receive).toHaveBeenCalledWith(
		expect.anything(),
		expect.objectContaining({
			mode: "update",
			destination: "/home/ubuntu/web",
		}),
	);
	expect(install).not.toHaveBeenCalled();
	expect(vm.commands.some((command) => command.startsWith("rm -rf"))).toBe(
		false,
	);
});

it("reinstalls on the fast-forwarded checkout when the lockfile changed", async () => {
	const vm = runtime(["pnpm-lock.yaml"]);
	await prepareEnvironmentRepositories(input, "vm", vm.runtime);
	expect(install).toHaveBeenCalledOnce();
	expect(vm.commands.some((command) => command.startsWith("rm -rf"))).toBe(
		false,
	);
});

it("reclones and reinstalls when the template checkout can't be fast-forwarded", async () => {
	const vm = runtime(["src/app.ts"], "c".repeat(40));
	await prepareEnvironmentRepositories(input, "vm", vm.runtime);
	expect(broker.receive).not.toHaveBeenCalled();
	expect(
		vm.commands.some((command) =>
			command.startsWith("rm -rf '/home/ubuntu/web'"),
		),
	).toBe(true);
	expect(install).toHaveBeenCalledOnce();
});

it("does a normal full preparation without a template", async () => {
	const vm = runtime(["src/app.ts"]);
	await prepareEnvironmentRepositories(
		{ ...input, incremental: null },
		"vm",
		vm.runtime,
	);
	expect(broker.receive).not.toHaveBeenCalled();
	expect(install).toHaveBeenCalledOnce();
});

it("reinstalls when the saved setup changed though no commit moved", async () => {
	const vm = runtime([]);
	const savedRecipe = environmentRecipe.parse({ install: "pnpm install" });
	await prepareEnvironmentRepositories(
		{
			...input,
			repositories: [{ ...input.repositories[0], savedRecipe }],
			incremental: {
				snapshotId: "template",
				commits: { "1": from },
				recipes: { "1": "" },
			},
		},
		"vm",
		vm.runtime,
	);
	// The checkout was reused (no reclone); only the setup changed.
	expect(vm.commands.some((command) => command.startsWith("rm -rf"))).toBe(
		false,
	);
	expect(install).toHaveBeenCalledOnce();
	expect(install.mock.calls[0]?.[0]).toMatchObject({
		command: expect.stringContaining("pnpm install"),
	});
});

it("reuses dependencies when the saved setup is the template's", async () => {
	const vm = runtime(["src/app.ts"]);
	const savedRecipe = environmentRecipe.parse({ install: "pnpm install" });
	const sources = [{ ...input.repositories[0], commit: from, savedRecipe }];
	const current = [{ ...input.repositories[0], savedRecipe }];
	const incremental = incrementalBase(
		{
			input_hash: environmentInputHash(sources, "tools", input.secretRevision),
			sources,
		},
		current,
		"tools",
		input.secretRevision,
		"template",
	);
	expect(incremental?.recipes?.["1"]).toContain("pnpm install");
	await prepareEnvironmentRepositories(
		{
			...input,
			repositories: [{ ...input.repositories[0], savedRecipe }],
			incremental,
		},
		"vm",
		vm.runtime,
	);
	expect(install).not.toHaveBeenCalled();
});

/** An EC2 build workspace: cloned when made, at the branch tip (`tip`). */
function clonedRuntime(tip: string, hasCommit: boolean) {
	const commands: string[] = [];
	let head = tip;
	const exec = vi.fn(async (_vm: string, argv: string[]) => {
		const command = argv.at(-1) ?? "";
		commands.push(command);
		const ok = (stdout = "") => ({ exitCode: 0, stdout, stderr: "" });
		if (command.includes("cat-file -e"))
			return hasCommit ? ok() : { exitCode: 1, stdout: "", stderr: "" };
		if (command.includes("reset -q --hard")) {
			head = to;
			return ok();
		}
		if (command.includes("rev-parse")) return ok(head);
		if (command.startsWith("ls -1")) return ok("README.md");
		if (command.startsWith("printf")) return ok("/home/ubuntu");
		return ok();
	});
	return {
		commands,
		runtime: {
			exec,
			writeTextFile: async () => {},
		} as unknown as WorkspaceRuntime,
	};
}

const fresh = { ...input, incremental: null };

it("puts an EC2 build's checkout on the resolved commit when the branch moved on", async () => {
	const vm = clonedRuntime("d".repeat(40), true);
	const [repo] = await prepareEnvironmentRepositories(
		fresh,
		"vm",
		vm.runtime,
		undefined,
		"/home/ubuntu/web",
	);
	expect(
		vm.commands.some((command) => command.includes(`reset -q --hard ${to}`)),
	).toBe(true);
	expect(repo?.commit).toBe(to);
});

it("leaves an EC2 build at the branch tip, and records it, when the resolved commit is not in the clone", async () => {
	const tip = "d".repeat(40);
	const vm = clonedRuntime(tip, false);
	const [repo] = await prepareEnvironmentRepositories(
		fresh,
		"vm",
		vm.runtime,
		undefined,
		"/home/ubuntu/web",
	);
	expect(vm.commands.some((command) => command.includes("reset -q"))).toBe(
		false,
	);
	expect(repo?.commit).toBe(tip);
});

it("does not touch an EC2 checkout already at the resolved commit", async () => {
	const vm = clonedRuntime(to, true);
	await prepareEnvironmentRepositories(
		fresh,
		"vm",
		vm.runtime,
		undefined,
		"/home/ubuntu/web",
	);
	expect(vm.commands.some((command) => command.includes("reset -q"))).toBe(
		false,
	);
});
