import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WorkspaceId } from "../../domain/ids";
import { machineWork } from "./chat-machine-work";

/**
 * Work that exists only on a chat's cloud machine, found by the real script on
 * real repositories. What cannot be checked never counts as clean.
 */
let root: string;
let repo: string;
const git = (cwd: string, ...args: string[]) =>
	execFileSync(
		"git",
		["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
		{ cwd, encoding: "utf8" },
	).trim();
const commit = (cwd: string, name: string) => {
	writeFileSync(join(cwd, name), name);
	git(cwd, "add", name);
	git(cwd, "commit", "-qm", name);
};
/** The machine is this computer: its commands run here. */
const machines = {
	ensureRunning: async () => undefined,
	exec: async (_id: unknown, command: string) => {
		try {
			return {
				exitCode: 0,
				stdout: execFileSync("bash", ["-c", command], { encoding: "utf8" }),
				stderr: "",
			};
		} catch (error) {
			return {
				exitCode: (error as { status: number }).status,
				stdout: "",
				stderr: "",
			};
		}
	},
};
const look = (over: object = {}, directory = repo) =>
	machineWork(
		{ ...machines, ...over } as never,
		WorkspaceId("vm-1"),
		directory,
	);

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "machine-work-"));
	const remote = join(root, "remote.git");
	git(root, "init", "-q", "--bare", "-b", "main", remote);
	repo = join(root, "it's app");
	git(root, "clone", "-q", remote, repo);
	commit(repo, "a.txt");
	git(repo, "push", "-q", "origin", "HEAD:main");
	git(repo, "fetch", "-q");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("work only the cloud machine has", () => {
	it("is none when everything is committed and pushed", async () => {
		expect(await look()).toEqual({ checked: true, found: [] });
	});
	it("is a changed file, staged or not", async () => {
		writeFileSync(join(repo, "a.txt"), "changed");
		expect(await look()).toEqual({ checked: true, found: ["1 changed file"] });
		git(repo, "add", "a.txt");
		expect(await look()).toEqual({ checked: true, found: ["1 changed file"] });
	});
	it("is every new file, inside a new folder too", async () => {
		execFileSync("mkdir", [join(repo, "new")]);
		writeFileSync(join(repo, "new/one.txt"), "1");
		writeFileSync(join(repo, "new/two\nlines.txt"), "2");
		expect(await look()).toEqual({ checked: true, found: ["2 new files"] });
	});
	it("is a commit no remote has, on any branch or on none", async () => {
		commit(repo, "b.txt");
		expect(await look()).toEqual({
			checked: true,
			found: ["1 commit that was not pushed"],
		});
		git(repo, "push", "-q", "origin", "HEAD:main");
		git(repo, "checkout", "-q", "-b", "side");
		commit(repo, "c.txt");
		git(repo, "checkout", "-q", "--detach");
		commit(repo, "d.txt");
		git(repo, "checkout", "-q", "main");
		expect((await look()).found).toEqual(["1 commit that was not pushed"]);
		git(repo, "checkout", "-q", "--detach", "side");
		commit(repo, "e.txt");
		expect((await look()).found).toEqual(["2 commits that were not pushed"]);
	});
	it("is not a commit ytimesy published itself (no remote branch follows it)", async () => {
		commit(repo, "b.txt");
		git(repo, "update-ref", "refs/ytimesy/published", "HEAD");
		expect(await look()).toEqual({ checked: true, found: [] });
	});
	it("is a stash", async () => {
		writeFileSync(join(repo, "a.txt"), "changed");
		git(repo, "stash", "-q");
		expect((await look()).found).toEqual(["1 stash"]);
	});
	it("is what another worktree of the repository holds", async () => {
		const other = join(root, "other tree");
		git(repo, "worktree", "add", "-q", "--detach", other);
		writeFileSync(join(other, "n.txt"), "n");
		expect((await look()).found).toEqual(["1 new file"]);
	});
	it("is all named at once", async () => {
		commit(repo, "b.txt");
		writeFileSync(join(repo, "a.txt"), "changed");
		writeFileSync(join(repo, "n.txt"), "n");
		expect((await look()).found).toEqual([
			"1 changed file",
			"1 new file",
			"1 commit that was not pushed",
		]);
	});
});

describe("a check that cannot be made is never a clean one", () => {
	const unchecked = { checked: false, found: [] };
	it("the machine does not start", async () => {
		const ensureRunning = async () => {
			throw new Error("paused");
		};
		expect(await look({ ensureRunning })).toEqual(unchecked);
	});
	it("the command does not run", async () => {
		const exec = async () => {
			throw new Error("unreachable");
		};
		expect(await look({ exec })).toEqual(unchecked);
	});
	it("the checkout is not there, or is no repository", async () => {
		expect(await look({}, join(root, "gone"))).toEqual(unchecked);
		expect(await look({}, root)).toEqual(unchecked);
	});
	it("a worktree it names is gone", async () => {
		const other = join(root, "other");
		git(repo, "worktree", "add", "-q", "--detach", other);
		rmSync(other, { recursive: true });
		expect(await look()).toEqual(unchecked);
	});
	it("the answer is empty or cut short", async () => {
		for (const stdout of ["", "changed 0\nnew 0\n", "hello"]) {
			const exec = async () => ({ exitCode: 0, stdout, stderr: "" });
			expect(await look({ exec })).toEqual(unchecked);
		}
	});
});
