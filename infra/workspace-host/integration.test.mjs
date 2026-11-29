// Integration test against the local Docker daemon. Skipped unless
// WORKSPACE_HOST_INTEGRATION=1. Builds ytimesy-workspace:base on first run
// (kept afterwards) and needs network access to github.com.
// Run: WORKSPACE_HOST_INTEGRATION=1 node --test infra/workspace-host/integration.test.mjs
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { once } from "node:events";
import { dirname } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { runnerSignedMaterial } from "../claude-runner-box/server.mjs";
import { createWorkspaceHostServer } from "./server.mjs";
import { createWorkspaces, detectRuntime, dockerCli, ensureBaseImage } from "./workspaces.mjs";

const enabled = process.env.WORKSPACE_HOST_INTEGRATION === "1";
const suffix = randomBytes(4).toString("hex");
const ID = `itest-${suffix}`;
const FORK_ID = `itest-fork-${suffix}`;
const REMOTE_DIR = "/tmp/checkpoint-remote.git";

describe("workspace host against local Docker", { skip: !enabled && "set WORKSPACE_HOST_INTEGRATION=1" }, () => {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	const timings = {};
	let server;
	let base;

	const call = async (method, target, input) => {
		const body = input === undefined ? "" : JSON.stringify(input);
		const expires = String(Date.now() + 300_000);
		const nonce = randomBytes(16).toString("hex");
		const signature = sign(null, Buffer.from(runnerSignedMaterial(method, target, expires, nonce, body)), privateKey).toString("base64url");
		const response = await fetch(base + target, {
			method,
			body: method === "GET" ? undefined : body,
			headers: {
				"content-type": "application/json",
				"x-ytimesy-delivery-expires": expires,
				"x-ytimesy-runner-nonce": nonce,
				"x-ytimesy-runner-signature-ed25519": signature,
			},
		});
		return { status: response.status, json: await response.json() };
	};
	const timed = async (name, run) => {
		const started = performance.now();
		const result = await run();
		timings[name] = Math.round(performance.now() - started);
		return result;
	};
	const exec = (id, command) => call("POST", `/v1/workspaces/${id}/exec`, { command, timeoutMs: 60_000 });

	before(async () => {
		const runtime = await detectRuntime(dockerCli);
		const build = await timed("baseImageMs", () => ensureBaseImage(dockerCli, { directory: dirname(fileURLToPath(import.meta.url)) }));
		timings.baseImageBuilt = build.built;
		const workspaces = createWorkspaces({ runtime, capacity: 3 });
		server = createWorkspaceHostServer({ publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"), workspaces });
		server.listen(0, "127.0.0.1");
		await once(server, "listening");
		base = `http://127.0.0.1:${server.address().port}`;
	});

	after(async () => {
		if (base) for (const id of [FORK_ID, ID]) await call("DELETE", `/v1/workspaces/${id}`);
		server?.close();
		console.log(`TIMINGS ${JSON.stringify(timings)}`);
	});

	it("reports health with the runc fallback", async () => {
		const { status, json } = await call("GET", "/health");
		assert.equal(status, 200);
		assert.equal(json.ok, true);
		assert.equal(json.runtime, "runc");
		assert.equal(json.capacity, 3);
	});

	it("creates a workspace from a public repo", async () => {
		const spec = { id: ID, cpu: 2, memoryMiB: 2048, diskMiB: 10240, checkout: { url: "https://github.com/octocat/Hello-World", ref: "master" } };
		const created = await timed("createMs", () => call("POST", "/v1/workspaces", spec));
		assert.deepEqual(created, { status: 201, json: { id: ID, state: "running" } });
		const again = await timed("createAgainMs", () => call("POST", "/v1/workspaces", spec));
		assert.deepEqual(again, { status: 201, json: { id: ID, state: "running" } });
		assert.deepEqual((await call("GET", `/v1/workspaces/${ID}`)).json, { id: ID, state: "running", cpu: 2, memoryMiB: 2048 });
	});

	it("runs commands as agent in /workspace on the checked-out branch", async () => {
		const { json } = await exec(ID, "ls && echo hi");
		assert.deepEqual({ ...json, stdout: json.stdout.trim().split("\n") }, { stdout: ["README", "hi"], stderr: "", exitCode: 0, timedOut: false, truncated: false });
		const who = await exec(ID, "whoami; pwd; git rev-parse --abbrev-ref HEAD; sudo -n true && echo sudo-ok");
		assert.deepEqual(who.json.stdout.trim().split("\n"), ["agent", "/workspace", "master", "sudo-ok"]);
		const nowhere = await call("POST", `/v1/workspaces/${ID}/exec`, { command: "pwd", cwd: "sub", timeoutMs: 10_000 });
		assert.equal(nowhere.json.exitCode, 1);
		assert.match(nowhere.json.stderr, /sub: No such file or directory/);
		await exec(ID, "mkdir sub");
		const env = await call("POST", `/v1/workspaces/${ID}/exec`, { command: 'echo "$GREETING" from $(pwd)', cwd: "sub", env: { GREETING: "hello there" }, timeoutMs: 10_000 });
		assert.equal(env.status, 200, JSON.stringify(env.json));
		assert.equal(env.json.stdout, "hello there from /workspace/sub\n");
		const failing = await exec(ID, "echo oops >&2; exit 7");
		assert.deepEqual(failing.json, { stdout: "", stderr: "oops\n", exitCode: 7, timedOut: false, truncated: false });
		const slow = await call("POST", `/v1/workspaces/${ID}/exec`, { command: "sleep 30", timeoutMs: 1_000 });
		assert.deepEqual([slow.json.timedOut, slow.json.exitCode], [true, null]);
	});

	it("writes and reads files inside /workspace only", async () => {
		const contents = Buffer.from("hello from the host\n");
		assert.deepEqual((await call("POST", `/v1/workspaces/${ID}/write`, { path: "notes/new.txt", base64: contents.toString("base64"), mode: 0o640 })).json, { ok: true });
		assert.deepEqual((await call("POST", `/v1/workspaces/${ID}/read`, { path: "/workspace/notes/new.txt" })).json, { base64: contents.toString("base64") });
		assert.equal((await exec(ID, "stat -c '%a %U' notes/new.txt")).json.stdout, "640 agent\n");
		assert.deepEqual((await call("POST", `/v1/workspaces/${ID}/read`, { path: "missing.txt" })).json, { base64: null });
		assert.equal((await call("POST", `/v1/workspaces/${ID}/read`, { path: "../etc/passwd" })).status, 400);
	});

	it("checkpoints to a bare repo without moving the branch or index", async () => {
		// The push runs inside the workspace, so the bare repo lives there too.
		await exec(ID, `git init -q --bare ${REMOTE_DIR} && echo changed >> README && git add README && echo staged-only > staged.txt`);
		const before = (await exec(ID, "git rev-parse HEAD; git status --porcelain")).json.stdout;
		const checkpoint = await call("POST", `/v1/workspaces/${ID}/checkpoint`, { remote: `file://${REMOTE_DIR}`, ref: `refs/ytimesy/wip/${ID}` });
		assert.equal(checkpoint.status, 200, JSON.stringify(checkpoint.json));
		assert.match(checkpoint.json.commit, /^[0-9a-f]{40}$/);
		assert.equal(checkpoint.json.pushed, true);
		assert.equal((await exec(ID, "git rev-parse HEAD; git status --porcelain")).json.stdout, before);
		const remote = await exec(ID, `git --git-dir=${REMOTE_DIR} rev-parse refs/ytimesy/wip/${ID}; git --git-dir=${REMOTE_DIR} show --stat --format=%P refs/ytimesy/wip/${ID}`);
		assert.match(remote.json.stdout, new RegExp(`^${checkpoint.json.commit}\n`));
		for (const file of ["README", "notes/new.txt", "staged.txt"]) assert.ok(remote.json.stdout.includes(file), file);
		const again = await call("POST", `/v1/workspaces/${ID}/checkpoint`, { remote: `file://${REMOTE_DIR}`, ref: `refs/ytimesy/wip/${ID}` });
		const trees = await exec(ID, `git rev-parse ${checkpoint.json.commit}^{tree} ${again.json.commit}^{tree}`);
		const [first, second] = trees.json.stdout.trim().split("\n");
		assert.equal(first, second, "the same changes checkpoint to the same tree");
	});

	it("forks the filesystem with the same limits", async () => {
		await exec(ID, "mkdir -p /tmp/ytimesy-sessions/s1 && echo 'parent prompt' > /tmp/ytimesy-sessions/s1/prompt.md");
		const forked = await timed("forkMs", () => call("POST", `/v1/workspaces/${ID}/fork`, { newId: FORK_ID }));
		assert.deepEqual(forked, { status: 201, json: { id: FORK_ID, state: "running" } });
		assert.equal((await exec(FORK_ID, "cat notes/new.txt")).json.stdout, "hello from the host\n");
		// The edge's per-session files in /tmp reach the fork too (gVisor keeps /tmp out of a commit).
		assert.equal((await exec(FORK_ID, "cat /tmp/ytimesy-sessions/s1/prompt.md")).json.stdout, "parent prompt\n");
		assert.deepEqual((await call("GET", `/v1/workspaces/${FORK_ID}`)).json, { id: FORK_ID, state: "running", cpu: 2, memoryMiB: 2048 });
		await exec(FORK_ID, "echo only-in-fork > fork.txt");
		assert.deepEqual((await call("POST", `/v1/workspaces/${ID}/read`, { path: "fork.txt" })).json, { base64: null });
		await exec(FORK_ID, "git stash -q -u");
		const clean = await call("POST", `/v1/workspaces/${FORK_ID}/checkpoint`, { remote: `file://${REMOTE_DIR}`, ref: `refs/ytimesy/wip/${FORK_ID}` });
		assert.deepEqual(clean.json, { commit: null, pushed: false }, "nothing changed");
	});

	it("pauses and resumes, and exec resumes a paused workspace", async () => {
		assert.deepEqual((await call("POST", `/v1/workspaces/${ID}/pause`)).json, { state: "paused" });
		assert.equal((await call("GET", `/v1/workspaces/${ID}`)).json.state, "paused");
		assert.deepEqual((await timed("resumeMs", () => call("POST", `/v1/workspaces/${ID}/resume`))).json, { state: "running" });
		assert.deepEqual((await call("POST", `/v1/workspaces/${ID}/resume`)).json, { state: "running" });
		await call("POST", `/v1/workspaces/${ID}/pause`);
		const auto = await timed("execOnPausedMs", () => exec(ID, "echo awake"));
		assert.equal(auto.json.stdout, "awake\n");
	});

	it("deletes idempotently", async () => {
		assert.deepEqual((await call("DELETE", `/v1/workspaces/${FORK_ID}`)).json, { ok: true });
		assert.deepEqual((await call("DELETE", `/v1/workspaces/${FORK_ID}`)).json, { ok: true });
		assert.deepEqual((await call("GET", `/v1/workspaces/${FORK_ID}`)).json, { id: FORK_ID, state: "missing" });
	});
});
