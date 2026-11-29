import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { managedGitSetupCommand } from "../adapters/managed-git-identity";
import { forkBaseScript, writerExportScript } from "./subagent-writer";

/** The signed-in user, as the managed setup installs them (author) with the bot as committer. */
const USER = {
	name: "Test User",
	email: "12345+testuser@users.noreply.github.com",
};
const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const sh = (script: string) =>
	execFileSync("sh", ["-c", script], { encoding: "utf8", stdio: "pipe" });

/** A parent checkout configured like a chat's: the user's identity and the managed hooks. */
function parentCheckout() {
	const root = mkdtempSync(join(tmpdir(), "fork-identity-"));
	dirs.push(root);
	const cwd = join(root, "repo");
	mkdirSync(cwd);
	sh(
		`cd ${cwd} && git init -q -b main && ${managedGitSetupCommand(cwd, USER)}`,
	);
	writeFileSync(join(cwd, "a.txt"), "one\n");
	sh(
		`cd ${cwd} && git add -A && git commit -q -m init --trailer 'Co-authored-by: ytimesy-agent[bot] <328807657+ytimesy-agent[bot]@users.noreply.github.com>'`,
	);
	return { root, cwd };
}

it("a fork commits its base and exports its work as the user, after its writer turn set up the checkout", () => {
	const { root, cwd } = parentCheckout();
	// The fork boots from the parent's disk: same config and hooks. Its base commit:
	const base = sh(forkBaseScript(cwd)).trim().split(/\s+/);
	const parentHead = base.at(-2) as string;
	const baseCommit = base.at(-1) as string;
	// The writer's turn binds its machine: the managed identity is set up with the user.
	sh(managedGitSetupCommand(cwd, USER));
	writeFileSync(join(cwd, "b.txt"), "two\n");
	const outDir = join(root, "out");
	// Must not throw "Managed Git identity required".
	sh(
		writerExportScript({
			cwd,
			label: "w1",
			base: baseCommit,
			parentHead,
			outDir,
		}),
	);
	const author = sh(`cd ${cwd} && git log -1 --format=%an`).trim();
	expect(author).toBe(USER.name);
	expect(sh(`cat ${outDir}/numstat`)).toContain("b.txt");
});

it("the fork's base commit keeps the parent's user identity, never replaces it with the bot", () => {
	const { cwd } = parentCheckout();
	sh(forkBaseScript(cwd));
	expect(sh(`cd ${cwd} && git config --local user.email`).trim()).toBe(
		USER.email,
	);
	expect(sh(`cd ${cwd} && git log -1 --format=%an`).trim()).toBe(USER.name);
});
