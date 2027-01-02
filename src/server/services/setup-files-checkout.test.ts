import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Exit } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceId } from "#/domain/ids";
import { MANAGED_GIT_BOT } from "../adapters/managed-git-identity";
import { commitAllArgv } from "../adapters/repository-setup";
import { ensureProjectCheckout } from "./project-workspace";
import type { WorkspaceMachines } from "./workspace-machines";

vi.mock("./managed-git-author", () => ({
	managedGitAuthorForUser: async () => null,
}));

/**
 * A new chat's copy of a project template whose setup left files the
 * repository neither tracks nor ignores, with real git: the machine is this
 * one, and the proxy's URL is a local repository.
 */
const ORIGIN = "https://proxy.example.test";
const BRANCH = "ytimesy/new-chat-1b2c3d";
let root = "";
let source = "";
let app = "";

const git = (directory: string, ...args: string[]) => {
	const result = spawnSync("git", [
		...["-C", directory, "-c", "user.name=t", "-c", "user.email=t@t"],
		...args,
	]);
	if (result.status !== 0) throw new Error(result.stderr.toString());
	return result.stdout.toString().trim();
};
const branch = () => git(app, "branch", "--show-current");
const read = (name: string) => readFile(join(app, name), "utf8");
async function upstreamCommit(name: string, text: string) {
	await writeFile(join(source, name), text);
	git(source, "add", ".");
	git(source, "commit", "-qm", name);
	return git(source, "rev-parse", "HEAD");
}

const machines = {
	exec: async (_vm: unknown, command: string) => {
		const result = spawnSync(
			"bash",
			[
				"-c",
				command
					.replaceAll(`${ORIGIN}/git/acme/app.git`, source)
					.replaceAll("GIT_ALLOW_PROTOCOL=https", "GIT_ALLOW_PROTOCOL=file"),
			],
			{ env: { PATH: process.env.PATH, HOME: root } },
		);
		return {
			exitCode: result.status ?? 1,
			stdout: result.stdout.toString(),
			stderr: result.stderr.toString(),
		};
	},
	writeTextFile: async (_vm: unknown, path: string, text: string) => {
		if (path !== "/tmp/ytimesy-project-cwd") await writeFile(path, text);
	},
} as unknown as WorkspaceMachines;

/** What a turn does before it runs. */
const prepare = (pinnedRevision?: string) =>
	Effect.runPromiseExit(
		ensureProjectCheckout(machines, "vm" as WorkspaceId, {
			userId: "alice",
			projectId: "11111111-1111-4111-8111-111111111111",
			owner: "acme",
			name: "app",
			folder: "app",
			fullName: "acme/app",
			branch: "main",
			workingBranch: BRANCH,
			installationId: "1",
			preserveCurrentBranch: true,
			...(pinnedRevision ? { pinnedRevision } : {}),
		}),
	);
/** What a turn does after it ran. */
function commitTurn() {
	const [command, ...args] = commitAllArgv(
		app,
		"Agent: work",
		MANAGED_GIT_BOT,
		MANAGED_GIT_BOT,
	) as [string, ...string[]];
	const result = spawnSync(command, args);
	expect(result.status, result.stderr.toString()).toBe(0);
}
const committed = () =>
	git(app, "diff", "--name-status", "refs/ytimesy/base", "HEAD")
		.split("\n")
		.filter(Boolean);

beforeEach(async () => {
	vi.stubEnv("YTIMESY_GIT_PROXY_URL", `${ORIGIN}/`);
	vi.stubEnv("YTIMESY_GIT_PROXY_SECRET", "p".repeat(48));
	root = await mkdtemp(join(tmpdir(), "ytimesy-setup-files-"));
	source = join(root, "source");
	app = join(root, "app");
	await mkdir(source);
	git(source, "init", "-q", "-b", "main");
	await upstreamCommit("one.txt", "one\n");
	git(root, "clone", "-q", source, "app");
	await writeFile(join(app, "setup made.json"), "made by setup\n");
	await writeFile(join(app, "kept.lock"), "lock\n");
});
afterEach(async () => {
	vi.unstubAllEnvs();
	await rm(root, { recursive: true, force: true });
});

describe("a template whose setup left untracked files", () => {
	it.each([true, false])(
		"starts the chat on its own branch with the files as they were (base commit known: %s)",
		async (pinned) => {
			const latest = await upstreamCommit("two.txt", "two\n");
			const outcome = await prepare(pinned ? latest : undefined);
			expect(Exit.isSuccess(outcome), String(outcome)).toBe(true);
			expect(branch()).toBe(BRANCH);
			expect(git(app, "rev-parse", "HEAD")).toBe(latest);
			expect(await read("setup made.json")).toBe("made by setup\n");
			expect(await read("kept.lock")).toBe("lock\n");
		},
	);

	it("commits none of them for a turn that changed nothing, and one the turn edited", async () => {
		await prepare();
		commitTurn();
		expect(committed()).toEqual([]);
		await writeFile(join(app, "setup made.json"), "edited\n");
		await writeFile(join(app, "new.txt"), "new\n");
		commitTurn();
		expect(committed()).toEqual(["A\tnew.txt", "A\tsetup made.json"]);
		expect(await read("kept.lock")).toBe("lock\n");
	});

	it("keeps one the agent committed itself", async () => {
		await prepare();
		git(app, "add", "kept.lock");
		// As the agent does: with the identity the checkout was given.
		expect(spawnSync("git", ["-C", app, "commit", "-qm", "lock"]).status).toBe(
			0,
		);
		await writeFile(join(app, "one.txt"), "changed\n");
		commitTurn();
		expect(committed()).toEqual(["A\tkept.lock", "M\tone.txt"]);
	});

	it("never overwrites one the repository has since got its own version of", async () => {
		const latest = await upstreamCommit("kept.lock", "theirs\n");
		expect(String(await prepare(latest))).toContain(
			"could not check out the fetched branch",
		);
		expect(await read("kept.lock")).toBe("lock\n");
	});
});

describe("work that is not setup's", () => {
	it("stays where it is when a tracked file was edited", async () => {
		await writeFile(join(app, "one.txt"), "edited\n");
		expect(Exit.isSuccess(await prepare())).toBe(true);
		expect(branch()).toBe("main");
		expect(await read("one.txt")).toBe("edited\n");
	});

	it("stays where it is once the chat has its branch and left it", async () => {
		await prepare();
		git(app, "switch", "-q", "-c", "agent/other");
		await writeFile(join(app, "mine.txt"), "mine\n");
		expect(Exit.isSuccess(await prepare())).toBe(true);
		expect(branch()).toBe("agent/other");
		expect(await read("mine.txt")).toBe("mine\n");
	});
});
