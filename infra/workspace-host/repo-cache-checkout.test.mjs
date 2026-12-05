// The checkout from the host's repository mirror: the in-container script and the create flow (docker mocked).
// Run: node --test infra/workspace-host/repo-cache-checkout.test.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createRepoCache } from "./repo-cache.mjs";
import { checkoutScript, createWorkspaces, envOnStdin, gitTokenEnv } from "./workspaces.mjs";

const gitEnv = (home) => ({ PATH: process.env.PATH, HOME: home });
const makeOrigin = (root) => {
	const origin = join(root, "origin");
	const git = (...args) => execFileSync("git", args, { encoding: "utf8", env: gitEnv(root) }).trim();
	git("init", "-q", "-b", "main", origin);
	git("-C", origin, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "first");
	return { origin, git };
};

function fakeDocker(rules) {
	const calls = [];
	const docker = async (args, options = {}) => {
		calls.push({ args, input: options.input?.toString() ?? "" });
		const rule = rules.find(([match]) => match(args));
		const answer = rule ? rule[1](args) : {};
		return {
			stdout: Buffer.from(answer.stdout ?? ""),
			stderr: Buffer.from(answer.stderr ?? ""),
			exitCode: answer.exitCode ?? 0,
			killed: false,
			truncated: false,
			stdoutTruncated: false,
		};
	};
	return { docker, calls };
}
const is = (...prefix) => (args) => prefix.every((part, index) => args[index] === part);
const rules = () => [
	[is("container", "inspect", "--", "ytimesy-ws-abcd1234"), () => ({ exitCode: 1, stderr: "Error: No such container: x" })],
	[is("ps"), () => ({ stdout: "" })],
];
const options = { runtime: "runc", capacity: 2, memoryAvailableMiB: () => 99999, diskFreeMiB: () => 900000 };
const spec = { id: "abcd1234", checkout: { url: "https://github.com/o/r.git", ref: "main", token: "tok" } };
const checkoutCall = (calls) => calls.find((call) => call.args.includes("workspace-script"));

describe("checkout from the host's repository mirror", () => {
	it("takes the branch from the mirror (GitHub unreachable), keeps origin plain and the token out", () => {
		const root = mkdtempSync(join(tmpdir(), "host-mirror-"));
		try {
			const { origin, git } = makeOrigin(root);
			const mirror = join(root, "mirror");
			git("clone", "-q", "--mirror", origin, mirror);
			const workspace = join(root, "workspace");
			execFileSync("mkdir", ["-p", workspace]);
			const input = envOnStdin(gitTokenEnv("ghs_MIRRORSECRET"));
			// The url points nowhere: only the mirror can answer.
			execFileSync("bash", ["-c", checkoutScript(workspace), "s", "file:///nonexistent/repo", "main", "", mirror], { input, env: gitEnv(root) });
			assert.equal(git("-C", workspace, "rev-parse", "HEAD"), git("-C", origin, "rev-parse", "main"));
			assert.equal(git("-C", workspace, "branch", "--show-current"), "main");
			assert.equal(git("-C", workspace, "rev-parse", "--abbrev-ref", "main@{upstream}"), "origin/main");
			assert.equal(git("-C", workspace, "remote", "get-url", "origin"), "file:///nonexistent/repo");
			assert.equal(git("-C", workspace, "rev-parse", "refs/ytimesy/base"), git("-C", workspace, "rev-parse", "HEAD"));
			const config = readFileSync(join(workspace, ".git", "config"), "utf8");
			assert.ok(!config.includes(mirror) && !config.includes("MIRRORSECRET"));
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("falls back to origin when the mirror is broken, and still restores a wipRef from origin", () => {
		const root = mkdtempSync(join(tmpdir(), "host-mirror-"));
		try {
			const { origin, git } = makeOrigin(root);
			const broken = join(root, "broken");
			execFileSync("mkdir", ["-p", broken]);
			const workspace = join(root, "workspace");
			execFileSync("mkdir", ["-p", workspace]);
			// A saved work-in-progress commit on a hidden ref, child of main's tip.
			git("-C", origin, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "wip");
			writeFileSync(join(origin, "w.txt"), "saved");
			git("-C", origin, "add", "w.txt");
			git("-C", origin, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "wip2");
			git("-C", origin, "update-ref", "refs/ytimesy/wip/x", "HEAD");
			git("-C", origin, "reset", "-q", "--hard", "HEAD~2");
			execFileSync("bash", ["-c", checkoutScript(workspace), "s", `file://${origin}`, "main", "refs/ytimesy/wip/x", broken], { input: "", env: gitEnv(root) });
			assert.equal(git("-C", workspace, "branch", "--show-current"), "main");
			assert.equal(readFileSync(join(workspace, "w.txt"), "utf8"), "saved");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("copies the verified mirror in, checks out from it, then removes the copy", async () => {
		const { docker, calls } = fakeDocker(rules());
		const repoCache = { use: async (_checkout, copy) => (await copy("/mirrors/r-x.git"), { outcome: "hit" }) };
		await createWorkspaces({ docker, repoCache, ...options }).create(spec);
		const cp = calls.findIndex((call) => call.args[0] === "cp");
		assert.deepEqual(calls[cp].args, ["cp", "/mirrors/r-x.git/.", "ytimesy-ws-abcd1234:/tmp/ytimesy-mirror"]);
		const checkout = checkoutCall(calls);
		assert.equal(checkout.args.at(-1), "/tmp/ytimesy-mirror");
		assert.equal(checkout.args.at(-3), "main");
		const removal = calls.findLastIndex((call) => call.args.includes("rm") && call.args.includes("/tmp/ytimesy-mirror"));
		assert.ok(cp < calls.indexOf(checkout) && calls.indexOf(checkout) < removal);
		assert.ok(!calls.some((call) => call.args.join(" ").includes("tok")));
	});

	it("clones directly (no copy, empty mirror argument) when the cache falls back or is off", async () => {
		for (const repoCache of [{ use: async () => ({ outcome: "fallback" }) }, null]) {
			const { docker, calls } = fakeDocker(rules());
			await createWorkspaces({ docker, repoCache, ...options }).create(spec);
			assert.ok(!calls.some((call) => call.args[0] === "cp"));
			assert.equal(checkoutCall(calls).args.at(-2), "main");
		}
	});

	it("falls back when the copy into the workspace fails", async () => {
		const { docker, calls } = fakeDocker([...rules(), [is("cp"), () => ({ exitCode: 1, stderr: "no space" })]]);
		const root = mkdtempSync(join(tmpdir(), "host-mirror-"));
		try {
			const { origin } = makeOrigin(root);
			const repoCache = createRepoCache({ directory: join(root, "cache"), log: { info() {} } });
			await createWorkspaces({ docker, repoCache, ...options }).create({ id: "abcd1234", checkout: { url: `file://${origin}`, ref: "main", token: "tok" } });
			assert.equal(checkoutCall(calls).args.at(-2), "main");
			assert.equal(repoCache.stats().fellBack, 1);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});
