// Unit tests: signatures, validation and the docker command lines (docker mocked).
// Run: node --test infra/workspace-host/server.test.mjs
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { runnerSignedMaterial } from "../claude-runner-box/server.mjs";
import { createWorkspaceHostServer, shutdownOnce, watchSpotInterruption } from "./server.mjs";
import {
	WORKSPACE_ROOT,
	checkoutArgs,
	checkoutScript,
	checkpointScript,
	createArgs,
	createWorkspaces,
	defaultCapacity,
	ensureBaseImage,
	envOnStdin,
	execArgs,
	forkCommitArgs,
	tmpCopyInArgs,
	tmpCopyOutArgs,
	gitTokenEnv,
	isWorkspaceId,
	parseCheckpointRequest,
	parseCreateRequest,
	parseExecRequest,
	parseWriteRequest,
	pauseArgs,
	workspacePath,
	templateCommitArgs,
	templateImageName,
	templateListArgs,
	templateRemoveArgs,
	parseSnapshotRequest,
} from "./workspaces.mjs";

const keyPair = () => {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	return { publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"), privateKey };
};

/** The edge's signing, as runnerRequestHeaders / runnerRequestEd25519Signature do it. */
export function signedHeaders(privateKey, method, target, body, { now = Date.now(), nonce = randomBytes(16).toString("hex"), expiresIn = 300_000 } = {}) {
	const expires = String(now + expiresIn);
	const signature = sign(null, Buffer.from(runnerSignedMaterial(method, target, expires, nonce, body)), privateKey).toString("base64url");
	return {
		"x-ytimesy-delivery-expires": expires,
		"x-ytimesy-runner-nonce": nonce,
		"x-ytimesy-runner-signature-ed25519": signature,
	};
}

const fakeWorkspaces = () => ({
	health: async () => ({ workspaces: 0, capacity: 4, freeSlots: 4, runtime: "runc" }),
	create: async (spec) => ({ id: spec.id, state: "running" }),
	describe: async (id) => ({ id, state: "missing" }),
	exec: async (_id, request) => ({ stdout: request.command, stderr: "", exitCode: 0, timedOut: false, truncated: false }),
});

async function withServer(publicKey, run, workspaces = fakeWorkspaces()) {
	const server = createWorkspaceHostServer({ publicKey, workspaces, log: { error() {} } });
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const base = `http://127.0.0.1:${server.address().port}`;
	try {
		await run(base);
	} finally {
		server.close();
	}
}

const call = async (base, method, target, headers, body = "") => {
	const response = await fetch(base + target, { method, headers, body: method === "GET" ? undefined : body });
	return { status: response.status, json: await response.json() };
};

describe("signature checks", () => {
	const edge = keyPair();
	const body = JSON.stringify({ id: "abcd1234", cpu: 2, memoryMiB: 8192, diskMiB: 20480 });

	it("accepts a valid signature", () =>
		withServer(edge.publicKey, async (base) => {
			const health = await call(base, "GET", "/health", signedHeaders(edge.privateKey, "GET", "/health", ""));
			assert.equal(health.status, 200);
			assert.deepEqual(health.json, { ok: true, version: "workspace-host-v1/1.2.0", workspaces: 0, capacity: 4, freeSlots: 4, runtime: "runc" });
			const created = await call(base, "POST", "/v1/workspaces", signedHeaders(edge.privateKey, "POST", "/v1/workspaces", body), body);
			assert.equal(created.status, 201);
			assert.deepEqual(created.json, { id: "abcd1234", state: "running" });
		}));

	it("signs the target with its query", () =>
		withServer(edge.publicKey, async (base) => {
			const headers = signedHeaders(edge.privateKey, "GET", "/v1/workspaces/abcd1234", "");
			assert.equal((await call(base, "GET", "/v1/workspaces/abcd1234?x=1", headers)).status, 403);
		}));

	it("refuses an expired request and one expiring too far ahead", () =>
		withServer(edge.publicKey, async (base) => {
			const expired = signedHeaders(edge.privateKey, "GET", "/health", "", { now: Date.now() - 301_000 });
			assert.deepEqual(await call(base, "GET", "/health", expired), { status: 403, json: { error: "forbidden: expired" } });
			const ahead = signedHeaders(edge.privateKey, "GET", "/health", "", { expiresIn: 10 * 60_000 });
			assert.deepEqual(await call(base, "GET", "/health", ahead), { status: 403, json: { error: "forbidden: expiry too far ahead" } });
		}));

	it("refuses a signature by another key", () =>
		withServer(edge.publicKey, async (base) => {
			const stranger = keyPair();
			const headers = signedHeaders(stranger.privateKey, "GET", "/health", "");
			assert.deepEqual(await call(base, "GET", "/health", headers), { status: 403, json: { error: "forbidden: bad signature" } });
		}));

	it("refuses a replayed nonce", () =>
		withServer(edge.publicKey, async (base) => {
			const headers = signedHeaders(edge.privateKey, "GET", "/health", "");
			assert.equal((await call(base, "GET", "/health", headers)).status, 200);
			assert.deepEqual(await call(base, "GET", "/health", headers), { status: 403, json: { error: "forbidden: replayed nonce" } });
		}));

	it("refuses a tampered body, method or path", () =>
		withServer(edge.publicKey, async (base) => {
			const headers = signedHeaders(edge.privateKey, "POST", "/v1/workspaces", body);
			const tampered = body.replace('"cpu":2', '"cpu":64');
			assert.deepEqual(await call(base, "POST", "/v1/workspaces", headers, tampered), { status: 403, json: { error: "forbidden: bad signature" } });
			const forPost = signedHeaders(edge.privateKey, "POST", "/v1/workspaces/abcd1234", "");
			assert.equal((await call(base, "DELETE", "/v1/workspaces/abcd1234", forPost)).status, 403);
			const forOther = signedHeaders(edge.privateKey, "GET", "/v1/workspaces/abcd1234", "");
			assert.equal((await call(base, "GET", "/v1/workspaces/zzzz1234", forOther)).status, 403);
		}));

	it("refuses unsigned requests, including /health", () =>
		withServer(edge.publicKey, async (base) => {
			assert.deepEqual(await call(base, "GET", "/health", {}), { status: 403, json: { error: "forbidden: missing expiry" } });
		}));

	it("answers JSON errors for bad ids, unknown routes and bad JSON", () =>
		withServer(edge.publicKey, async (base) => {
			const get = (target) => call(base, "GET", target, signedHeaders(edge.privateKey, "GET", target, ""));
			assert.deepEqual(await get("/v1/workspaces/BAD"), { status: 400, json: { error: "id must match ^[a-z0-9-]{8,64}$" } });
			assert.deepEqual(await get("/v1/nothing"), { status: 404, json: { error: "not found" } });
			assert.deepEqual(await get("/v1/workspaces/abcd1234/exec"), { status: 405, json: { error: "method not allowed" } });
			const target = "/v1/workspaces/abcd1234/exec";
			const bad = await call(base, "POST", target, signedHeaders(edge.privateKey, "POST", target, "{"), "{");
			assert.deepEqual(bad, { status: 400, json: { error: "body is not JSON" } });
		}));
});

describe("validation", () => {
	it("accepts only ^[a-z0-9-]{8,64}$ ids", () => {
		for (const id of ["abcd1234", "a".repeat(64), "chat-0123-abcd"]) assert.equal(isWorkspaceId(id), true, id);
		for (const id of ["short", "a".repeat(65), "ABCD1234", "abcd_1234", "../abcdef12", "abcd1234\n", 12345678, undefined])
			assert.equal(isWorkspaceId(id), false, String(id));
	});

	it("builds the base image again when its Dockerfile changed, and only then", async () => {
		const calls = [];
		let label = "";
		const docker = async (args) => {
			calls.push(args);
			if (args[0] === "image") return { exitCode: label ? 0 : 1, stdout: Buffer.from(`${label}\n`), stderr: Buffer.from("") };
			label = args[args.indexOf("--label") + 1].split("=")[1];
			return { exitCode: 0, stdout: Buffer.from(""), stderr: Buffer.from("") };
		};
		let dockerfile = "FROM ubuntu\n";
		const readFile = () => dockerfile;
		assert.deepEqual(await ensureBaseImage(docker, { directory: "/d", readFile }), { built: true });
		assert.deepEqual(await ensureBaseImage(docker, { directory: "/d", readFile }), { built: false });
		dockerfile = "FROM ubuntu\nRUN apt-get install -y tmux\n";
		assert.deepEqual(await ensureBaseImage(docker, { directory: "/d", readFile }), { built: true });
		assert.equal(calls.filter((args) => args[0] === "build").length, 2);
	});

	it("installs what every agent command and search needs in the base image", () => {
		const dockerfile = readFileSync(new URL("./Dockerfile", import.meta.url), "utf8");
		for (const tool of ["tmux", "python3", "git", "ripgrep", "jq", "acl"])
			assert.match(dockerfile, new RegExp(`\\s${tool}\\s`), tool);
	});

	it("keeps paths inside /workspace", () => {
		assert.equal(workspacePath("src/a.ts"), "/workspace/src/a.ts");
		assert.equal(workspacePath("/workspace/b"), "/workspace/b");
		assert.equal(workspacePath("."), WORKSPACE_ROOT);
		assert.equal(workspacePath("a/../b"), "/workspace/b");
		// The edge also keeps per-session files in the container's /tmp and the agent's home.
		assert.equal(workspacePath("/tmp/ytimesy-sessions/s1/prompt.md"), "/tmp/ytimesy-sessions/s1/prompt.md");
		assert.equal(workspacePath("/home/agent/.codex/auth.json"), "/home/agent/.codex/auth.json");
		// The project's secrets file, where every turn writes it (src/domain/project-secret.ts).
		assert.equal(workspacePath("/var/tmp/ytimesy-secrets/agent.env"), "/var/tmp/ytimesy-secrets/agent.env");
		assert.doesNotThrow(() => parseWriteRequest({ path: "/var/tmp/ytimesy-secrets/agent.env", base64: "", mode: 0o600 }));
		for (const path of ["../etc/passwd", "/etc/passwd", "/workspace/../root", "/workspacex/a", "/tmp", "/tmpx/a", "/home/agentx/a", "/home/other/a", "/tmp/../etc/shadow", "/var/tmp/other", "/var/tmp/ytimesy-secrets", "/var/tmp/ytimesy-secretsx/a", "a\0b", "", 3, undefined])
			assert.equal(workspacePath(path), null, String(path));
	});

	it("checks create, exec, write and checkpoint requests", () => {
		const base = { id: "abcd1234", cpu: 2, memoryMiB: 8192, diskMiB: 20480 };
		assert.deepEqual(parseCreateRequest(base), { ...base, image: undefined, checkout: undefined });
		assert.throws(() => parseCreateRequest({ ...base, cpu: 0 }), { status: 400 });
		assert.throws(() => parseCreateRequest({ ...base, image: "--privileged" }), { status: 400 });
		assert.throws(() => parseCreateRequest({ ...base, checkout: { url: "ext::sh -c id", ref: "main" } }), { status: 400 });
		assert.throws(() => parseCreateRequest({ ...base, checkout: { url: "https://github.com/a/b", ref: "--upload-pack=x" } }), { status: 400 });
		assert.throws(() => parseExecRequest({ command: "ls", cwd: "../" }), { status: 400 });
		assert.throws(() => parseExecRequest({ command: "ls", timeoutMs: 900_001 }), { status: 400 });
		assert.throws(() => parseExecRequest({ command: "ls", env: { "A-B": "x" } }), { status: 400 });
		assert.deepEqual(parseExecRequest({ command: "ls", cwd: "src" }), { command: "ls", cwd: "/workspace/src", timeoutMs: 120_000, env: {} });
		assert.throws(() => parseWriteRequest({ path: "../x", base64: "" }), { status: 400 });
		assert.throws(() => parseWriteRequest({ path: "x", base64: "", mode: 0o10000 }), { status: 400 });
		assert.throws(() => parseCheckpointRequest({ remote: "https://github.com/a/b", ref: "main" }), { status: 400 });
		assert.equal(parseCheckpointRequest({ remote: "file:///tmp/r.git", ref: "refs/ytimesy/wip/abcd1234" }).message, "ytimesy checkpoint");
	});

	it("counts capacity in whole 8 GiB workspaces after the host's reserve: memory is never overcommitted", () => {
		// m6i.2xlarge: 32 GiB, about 31 GiB seen by Linux.
		assert.equal(defaultCapacity(31 * 1024 ** 3), 3);
		assert.equal(defaultCapacity(64 * 1024 ** 3), 7);
		assert.equal(defaultCapacity(8 * 1024 ** 3), 1);
		// Slots x 8 GiB + the reserve fit in the host's memory.
		for (const gib of [16, 31, 32, 62, 64, 128])
			assert.ok(defaultCapacity(gib * 1024 ** 3) * 8 + 3 <= gib || gib < 11, String(gib));
		// A workspace's memory is a ceiling (admission follows real memory, density.mjs): the largest machine size (16 GiB) is accepted, more is not.
		assert.doesNotThrow(() => parseCreateRequest({ id: "abcd1234", cpu: 4, memoryMiB: 8192, diskMiB: 1024 }));
		assert.doesNotThrow(() => parseCreateRequest({ id: "abcd1234", cpu: 8, memoryMiB: 16384, diskMiB: 65536 }));
		assert.throws(() => parseCreateRequest({ id: "abcd1234", cpu: 4, memoryMiB: 16385, diskMiB: 1024 }), { status: 400 });
		assert.throws(() => parseCreateRequest({ id: "abcd1234", cpu: 4, memoryMiB: 255, diskMiB: 1024 }), { status: 400 });
	});
});

describe("templates: a built workspace kept as an image that chats start from", () => {
	it("names the image, and commits, lists and removes it with plain docker commands", () => {
		assert.equal(templateImageName("tpl-abcd1234"), "ytimesy-template:tpl-abcd1234");
		assert.deepEqual(templateCommitArgs("abcd1234", "tpl-efgh5678"), ["commit", "--pause=true", "ytimesy-ws-abcd1234", "ytimesy-template:tpl-efgh5678"]);
		assert.equal(templateCommitArgs("abcd1234", "tpl-efgh5678", false)[1], "--pause=false");
		assert.deepEqual(templateListArgs().slice(0, 4), ["image", "ls", "--filter", "reference=ytimesy-template:*"]);
		assert.deepEqual(templateRemoveArgs("tpl-efgh5678"), ["image", "rm", "--", "ytimesy-template:tpl-efgh5678"]);
	});

	it("checks a snapshot request: a template name shaped like a workspace id, nothing else", () => {
		assert.deepEqual(parseSnapshotRequest({ name: "tpl-abcd1234" }), { name: "tpl-abcd1234" });
		for (const name of [undefined, "", "short", "Has-Capitals1", "has_underscore1", "../../etc/passwd", "a".repeat(65), "tpl abcd1234"])
			assert.throws(() => parseSnapshotRequest({ name }), { status: 400 }, String(name));
	});

	it("snapshots a workspace to its template image, and answers 404 for one that is not there", async () => {
		const { docker, calls } = fakeDocker([
			[is("container", "inspect", "--", "ytimesy-ws-abcd1234"), () => inspected("running")],
			[is("container", "inspect", "--", "ytimesy-ws-nothere1"), () => missing],
		]);
		const workspaces = createWorkspaces({ docker, runtime: "runc", capacity: 2 });
		assert.deepEqual(await workspaces.snapshot("abcd1234", { name: "tpl-efgh5678" }), { name: "tpl-efgh5678", image: "ytimesy-template:tpl-efgh5678" });
		const commit = calls.find((call) => call.args[0] === "commit");
		assert.deepEqual(commit.args, ["commit", "--pause=true", "ytimesy-ws-abcd1234", "ytimesy-template:tpl-efgh5678"]);
		await assert.rejects(() => workspaces.snapshot("nothere1", { name: "tpl-efgh5678" }), { status: 404 });
	});

	it("lists the templates this host holds, removes one idempotently, and reports them in health", async () => {
		const { docker, calls } = fakeDocker([
			[is("image", "ls"), () => ({ stdout: "tpl-abcd1234\t2.1GB\t2026-12-03 06:00:00 +0000 UTC\ntpl-efgh5678\t900MB\t2026-12-03 06:10:00 +0000 UTC\n" })],
			[is("image", "rm"), (args) => (args.at(-1).endsWith("tpl-gone1234") ? { exitCode: 1, stderr: "Error: No such image: ytimesy-template:tpl-gone1234" } : {})],
			[is("ps"), () => ({ stdout: "" })],
		]);
		const workspaces = createWorkspaces({ docker, runtime: "runc", capacity: 2, memoryAvailableMiB: () => 4096, diskFreeMiB: () => 400000 });
		assert.deepEqual((await workspaces.templates()).map((template) => template.name), ["tpl-abcd1234", "tpl-efgh5678"]);
		assert.deepEqual(await workspaces.removeTemplate("tpl-abcd1234"), { removed: true });
		assert.deepEqual(await workspaces.removeTemplate("tpl-gone1234"), { removed: false });
		assert.ok(calls.some((call) => call.args[0] === "image" && call.args[1] === "rm"));
		assert.deepEqual((await workspaces.health()).templates, ["tpl-abcd1234", "tpl-efgh5678"]);
	});
});

/** A docker double: answers by the first matching rule, records every call. */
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

const inspected = (state, labels = {}) => ({
	stdout: JSON.stringify([
		{ State: { Running: state !== "exited", Paused: state === "paused" }, Config: { Labels: { "ytimesy.cpu": "2", "ytimesy.memory-mib": "8192", "ytimesy.disk-mib": "20480", ...labels } } },
	]),
});
const missing = { exitCode: 1, stderr: "Error: No such container: x" };
const is = (...prefix) => (args) => prefix.every((part, index) => args[index] === part);

describe("docker command lines", () => {
	it("builds create with runtime, limits and the /workspace working dir", () => {
		const args = createArgs({ id: "abcd1234", cpu: 2, memoryMiB: 8192, diskMiB: 20480, image: "ytimesy-workspace:base", runtime: "runsc" });
		assert.deepEqual(args, [
			"run", "--detach", "--name", "ytimesy-ws-abcd1234",
			"--label", "ytimesy.workspace=abcd1234", "--label", "ytimesy.cpu=2", "--label", "ytimesy.memory-mib=8192", "--label", "ytimesy.disk-mib=20480",
			"--runtime=runsc", "--cpus=2", "--memory=8192m", "--memory-swap=8192m", "--pids-limit=8192",
			"--restart=unless-stopped", "--init", "--hostname=workspace", "--workdir=/workspace",
			"--", "ytimesy-workspace:base", "sleep", "infinity",
		]);
		assert.ok(createArgs({ id: "abcd1234", cpu: 1, memoryMiB: 512, diskMiB: 1024, image: "i", runtime: "runc", diskQuota: true }).includes("size=1024m"));
	});

	it("builds exec as bash -lc for user agent with the command as one argument", () => {
		const args = execArgs("abcd1234", { command: "ls && echo $(whoami); rm -rf /", cwd: "/workspace/src", timeoutMs: 1500 });
		assert.deepEqual(args.slice(0, 12), ["exec", "--interactive", "--user", "agent", "--workdir", "/workspace", "ytimesy-ws-abcd1234", "timeout", "--kill-after=5", "1.5s", "bash", "-c"]);
		assert.match(args[12], /cd -- "\$2" \|\| exit 1; exec bash -lc "\$1"$/);
		assert.deepEqual(args.slice(13), ["workspace-exec", "ls && echo $(whoami); rm -rf /", "/workspace/src"]);
	});

	it("builds fork as docker commit plus a container with the parent's limits", async () => {
		assert.deepEqual(forkCommitArgs("abcd1234", "efgh5678"), ["commit", "--pause=true", "ytimesy-ws-abcd1234", "ytimesy-workspace-fork:efgh5678"]);
		assert.equal(forkCommitArgs("abcd1234", "efgh5678", false)[1], "--pause=false");
		const { docker, calls } = fakeDocker([
			[is("container", "inspect", "--", "ytimesy-ws-efgh5678"), () => missing],
			[is("container", "inspect", "--", "ytimesy-ws-abcd1234"), () => inspected("running", { "ytimesy.cpu": "4", "ytimesy.memory-mib": "16384" })],
			[is("ps"), () => ({ stdout: "abcd1234\n" })],
		]);
		const workspaces = createWorkspaces({ docker, runtime: "runc", capacity: 2 });
		assert.deepEqual(await workspaces.fork("abcd1234", "efgh5678"), { id: "efgh5678", state: "running" });
		const run = calls.find((call) => call.args[0] === "run").args;
		assert.ok(calls.some((call) => call.args[0] === "commit"));
		for (const part of ["--cpus=4", "--memory=16384m", "ytimesy.fork-image=ytimesy-workspace-fork:efgh5678", "ytimesy-workspace-fork:efgh5678"]) assert.ok(run.includes(part), part);
	});

	it("copies the parent's /tmp into a fork (gVisor keeps /tmp in memory, so a committed image lacks it)", async () => {
		const out = tmpCopyOutArgs("abcd1234");
		assert.deepEqual(out.slice(0, 5), ["exec", "--user", "agent", "ytimesy-ws-abcd1234", "bash"]);
		assert.match(out.at(-1), /tar -C \/tmp -cf -/);
		const into = tmpCopyInArgs("efgh5678");
		assert.deepEqual(into.slice(0, 6), ["exec", "--interactive", "--user", "agent", "ytimesy-ws-efgh5678", "bash"]);
		assert.match(into.at(-1), /base64 -d \| tar -C \/tmp -xf -/);
		const { docker, calls } = fakeDocker([
			[is("container", "inspect", "--", "ytimesy-ws-efgh5678"), () => missing],
			[is("container", "inspect", "--", "ytimesy-ws-abcd1234"), () => inspected("running")],
			[is("ps"), () => ({ stdout: "abcd1234\n" })],
			[(args) => args[0] === "exec" && /tar -C \/tmp -cf/.test(args.at(-1)), () => ({ stdout: "dGFyYnl0ZXM=" })],
		]);
		const workspaces = createWorkspaces({ docker, runtime: "runc", capacity: 2 });
		await workspaces.fork("abcd1234", "efgh5678");
		const copy = calls.find((call) => call.args[0] === "exec" && /base64 -d \| tar/.test(call.args.at(-1)));
		assert.equal(copy.input, "dGFyYnl0ZXM=");
	});

	it("still forks when the /tmp copy fails: it is best effort", async () => {
		const { docker } = fakeDocker([
			[is("container", "inspect", "--", "ytimesy-ws-efgh5678"), () => missing],
			[is("container", "inspect", "--", "ytimesy-ws-abcd1234"), () => inspected("running")],
			[is("ps"), () => ({ stdout: "abcd1234\n" })],
			[(args) => args[0] === "exec" && /tar -C \/tmp/.test(args.at(-1)), () => ({ exitCode: 1, stderr: "boom" })],
		]);
		const workspaces = createWorkspaces({ docker, runtime: "runc", capacity: 2 });
		assert.deepEqual(await workspaces.fork("abcd1234", "efgh5678"), { id: "efgh5678", state: "running" });
	});

	it("builds pause and resume, and resumes a paused workspace before exec", async () => {
		assert.deepEqual(pauseArgs("abcd1234"), ["pause", "ytimesy-ws-abcd1234"]);
		const { docker, calls } = fakeDocker([[is("container", "inspect"), () => inspected("paused")]]);
		const workspaces = createWorkspaces({ docker, runtime: "runc", capacity: 2 });
		const result = await workspaces.exec("abcd1234", parseExecRequest({ command: "true", env: { SECRET: "s3cret" } }));
		assert.equal(result.exitCode, 0);
		assert.deepEqual(calls.map((call) => call.args[0]), ["container", "unpause", "exec"]);
		assert.equal(calls[2].input, "SECRET=s3cret\0");
		assert.ok(!calls[2].args.join(" ").includes("s3cret"), "env values never reach argv");
	});

	it("creates once per id, clones with the token on stdin only, and refuses when full", async () => {
		let exists = false;
		const { docker, calls } = fakeDocker([
			[is("container", "inspect", "--", "ytimesy-ws-abcd1234"), () => (exists ? inspected("running") : missing)],
			[is("container", "inspect"), () => missing],
			[is("ps"), () => ({ stdout: exists ? "abcd1234\n" : "" })],
			[is("run"), () => ((exists = true), {})],
		]);
		const workspaces = createWorkspaces({ docker, runtime: "runc", capacity: 1 });
		const spec = parseCreateRequest({ id: "abcd1234", cpu: 2, memoryMiB: 8192, diskMiB: 20480, checkout: { url: "https://github.com/octocat/Hello-World", ref: "master", token: "ghs_secret" } });
		assert.deepEqual(await workspaces.create(spec), { id: "abcd1234", state: "running" });
		assert.deepEqual(await workspaces.create(spec), { id: "abcd1234", state: "running" });
		assert.equal(calls.filter((call) => call.args[0] === "run").length, 1);
		const clone = calls.find((call) => call.args.includes("https://github.com/octocat/Hello-World"));
		assert.deepEqual(clone.args.slice(-3), ["https://github.com/octocat/Hello-World", "master", ""]);
		assert.ok(!clone.args.join(" ").includes("ghs_secret"));
		assert.equal(clone.input, envOnStdin(gitTokenEnv("ghs_secret")).toString());
		await assert.rejects(workspaces.create({ ...spec, id: "other123", checkout: undefined }), { status: 503, message: "host full" });
	});

	it("clones as the agent user into a checkout git and the edge's turn can use as they are", () => {
		const root = mkdtempSync(join(tmpdir(), "host-checkout-"));
		try {
			const origin = join(root, "origin");
			const home = join(root, "home");
			const workspace = join(root, "workspace");
			const git = (...args) => execFileSync("git", args, { encoding: "utf8", env: { PATH: process.env.PATH, HOME: home } }).trim();
			for (const dir of [home, workspace]) execFileSync("mkdir", ["-p", dir]);
			git("init", "-q", "-b", "main", origin);
			git("-C", origin, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "first");
			const args = checkoutArgs("abcd1234", { url: `file://${origin}`, ref: "main" });
			assert.deepEqual(args.slice(0, 5), ["exec", "--interactive", "--user", "agent", "ytimesy-ws-abcd1234"]);
			assert.equal(args[args.indexOf("-c") + 1], checkoutScript(WORKSPACE_ROOT));
			execFileSync("bash", ["-c", checkoutScript(workspace), "workspace-script", `file://${origin}`, "main", ""], {
				input: "",
				env: { PATH: process.env.PATH, HOME: home },
			});
			assert.equal(git("-C", workspace, "branch", "--show-current"), "main");
			assert.equal(git("-C", workspace, "rev-parse", "--abbrev-ref", "main@{upstream}"), "origin/main");
			// The chat's base, as a Freestyle clone records it (refs/ytimesy/base).
			assert.equal(git("-C", workspace, "rev-parse", "refs/ytimesy/base"), git("-C", workspace, "rev-parse", "HEAD"));
			// The bot until the edge's turn names the signed-in user, as on Freestyle.
			assert.equal(git("-C", workspace, "config", "--local", "user.name"), "ytimesy-agent[bot]");
			assert.equal(git("-C", workspace, "config", "--local", "user.email"), "328807657+ytimesy-agent[bot]@users.noreply.github.com");
			assert.deepEqual(git("config", "--global", "--get-all", "safe.directory").split("\n"), [workspace]);
			// The origin is GitHub's plain URL: the edge's git proxy config rewrites it each step.
			assert.equal(git("-C", workspace, "remote", "get-url", "origin"), `file://${origin}`);
			// A second run (a retried create) changes nothing and adds no duplicate.
			execFileSync("bash", ["-c", checkoutScript(workspace), "workspace-script", `file://${origin}`, "main", ""], {
				input: "",
				env: { PATH: process.env.PATH, HOME: home },
			});
			assert.deepEqual(git("config", "--global", "--get-all", "safe.directory").split("\n"), [workspace]);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("leaves the clone token nowhere in the checkout or the agent's git config, so a template image never holds it", () => {
		const root = mkdtempSync(join(tmpdir(), "host-token-"));
		try {
			const origin = join(root, "origin");
			const home = join(root, "home");
			const workspace = join(root, "workspace");
			const env = { PATH: process.env.PATH, HOME: home };
			const git = (...args) => execFileSync("git", args, { encoding: "utf8", env }).trim();
			for (const dir of [home, workspace]) execFileSync("mkdir", ["-p", dir]);
			git("init", "-q", "-b", "main", origin);
			git("-C", origin, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "first");
			const token = "ghs_templatesecret";
			const input = envOnStdin(gitTokenEnv(token));
			// A first clone, then the delta fetch a chat starting from the image does.
			for (let run = 0; run < 2; run++)
				execFileSync("bash", ["-c", checkoutScript(workspace), "s", `file://${origin}`, "main", ""], { input, env });
			const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
			// grep exits 1 when nothing matches, which is the pass.
			const found = spawnSync("grep", ["-rlaF", "-e", token, "-e", basic, workspace, home], { env, encoding: "utf8" });
			assert.equal(found.status, 1, `token found in: ${found.stdout}`);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("saves work in progress: edits, and commits no remote has; a clean pushed tree saves nothing; a new checkout restores it", () => {
		const root = mkdtempSync(join(tmpdir(), "workspace-wip-"));
		try {
			const origin = join(root, "origin");
			const home = join(root, "home");
			const workspace = join(root, "workspace");
			const again = join(root, "again");
			const env = { PATH: process.env.PATH, HOME: home };
			const git = (...args) => execFileSync("git", args, { encoding: "utf8", env }).trim();
			for (const dir of [home, workspace, again]) execFileSync("mkdir", ["-p", dir]);
			git("init", "-q", "-b", "main", origin);
			git("-C", origin, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "first");
			git("-C", origin, "config", "receive.denyCurrentBranch", "ignore");
			const checkout = (dir, wip = "") =>
				execFileSync("bash", ["-c", checkoutScript(dir), "s", `file://${origin}`, "main", wip], { input: "", env });
			const save = () =>
				execFileSync("bash", ["-c", checkpointScript(workspace), "s", `file://${origin}`, "refs/ytimesy/wip/chat", "wip"], {
					input: "",
					encoding: "utf8",
					env,
				});
			checkout(workspace);
			// The agent's ~/.gitconfig and the checkout's own config send the remote
			// through the edge's git proxy; the save must reach the remote itself.
			git("config", "--global", `url.file:///nonexistent-proxy/.insteadOf`, `file://${origin}`);
			git("-C", workspace, "config", `url.file:///nonexistent-local/.insteadOf`, `file://${origin}`);
			// Clean and on the remote: nothing to save.
			assert.equal(save(), "");
			// A commit the remote does not have is saved as it is.
			execFileSync("bash", ["-c", "echo committed > c.txt && git add c.txt && git commit -qm local"], { cwd: workspace, env });
			const local = git("-C", workspace, "rev-parse", "HEAD");
			assert.equal(save(), `commit ${local}\npushed\n`);
			assert.equal(git("-C", origin, "rev-parse", "refs/ytimesy/wip/chat"), local);
			// Uncommitted and untracked edits are saved on top, the branch and index untouched.
			execFileSync("bash", ["-c", "echo edited > c.txt && echo new > n.txt"], { cwd: workspace, env });
			assert.match(save(), /^commit [0-9a-f]{40}\npushed\n$/);
			assert.equal(git("-C", workspace, "rev-parse", "HEAD"), local);
			assert.equal(git("-C", workspace, "status", "--porcelain"), "M c.txt\n?? n.txt");
			// The branch moved on upstream since the save: the restore must not
			// read as reverting it.
			git("-C", origin, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "newer upstream");
			// A workspace made again from the ref has every file back (a new
			// container: no proxy config of the agent's yet).
			git("config", "--global", "--remove-section", "url.file:///nonexistent-proxy/");
			checkout(again, "refs/ytimesy/wip/chat");
			assert.equal(execFileSync("cat", [join(again, "c.txt"), join(again, "n.txt")], { encoding: "utf8" }), "edited\nnew\n");
			// On the commit it was saved on (the unpushed local one), with only the user's own edits pending.
			assert.equal(git("-C", again, "rev-parse", "HEAD"), local);
			assert.equal(git("-C", again, "status", "--porcelain"), "M c.txt\n?? n.txt");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("leaves untracked regenerable folders out of a saved tree, and nothing else", () => {
		const root = mkdtempSync(join(tmpdir(), "workspace-wip-regen-"));
		try {
			const origin = join(root, "origin");
			const home = join(root, "home");
			const workspace = join(root, "workspace");
			const env = { PATH: process.env.PATH, HOME: home };
			const git = (...args) => execFileSync("git", args, { encoding: "utf8", env }).trim();
			for (const dir of [home, workspace]) execFileSync("mkdir", ["-p", dir]);
			git("init", "-q", "-b", "main", origin);
			git("-C", origin, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "first");
			git("-C", origin, "config", "receive.denyCurrentBranch", "ignore");
			execFileSync("bash", ["-c", checkoutScript(workspace), "s", `file://${origin}`, "main", ""], { input: "", env });
			// No .gitignore: dependencies and caches sit untracked next to source.
			execFileSync(
				"bash",
				[
					"-c",
					"mkdir -p node_modules/a packages/app/node_modules/b .next/cache src build && echo x > node_modules/a/i.js && echo x > packages/app/node_modules/b/i.js && echo x > .next/cache/c && echo src > src/main.ts && echo gen > build/hand-written.sh && echo '[x]' > 'src/[id].tsx' && echo mine > node_modules_notes.txt && echo tracked > tracked.txt && git add tracked.txt && git commit -qm t && echo changed > tracked.txt",
				],
				{ cwd: workspace, env },
			);
			execFileSync("bash", ["-c", checkpointScript(workspace), "s", `file://${origin}`, "refs/ytimesy/wip/chat", "wip"], { input: "", env });
			const saved = git("-C", origin, "ls-tree", "-r", "--name-only", "refs/ytimesy/wip/chat").split("\n");
			assert.deepEqual(saved.sort(), ["build/hand-written.sh", "node_modules_notes.txt", "src/[id].tsx", "src/main.ts", "tracked.txt"].sort());
			assert.equal(git("-C", origin, "show", "refs/ytimesy/wip/chat:tracked.txt"), "changed");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("removes a half-made workspace when its checkout fails", async () => {
		const { docker, calls } = fakeDocker([
			[is("container", "inspect"), () => missing],
			[(args) => args.includes("https://github.com/a/b"), () => ({ exitCode: 128, stderr: "fatal: repository not found" })],
		]);
		const workspaces = createWorkspaces({ docker, runtime: "runc", capacity: 1 });
		const spec = parseCreateRequest({ id: "abcd1234", cpu: 1, memoryMiB: 1024, diskMiB: 1024, checkout: { url: "https://github.com/a/b", ref: "main" } });
		await assert.rejects(workspaces.create(spec), /checkout failed: fatal: repository not found/);
		assert.deepEqual(calls.at(-1).args, ["rm", "--force", "--volumes", "ytimesy-ws-abcd1234"]);
	});

	it("remembers checkpoint targets for shutdown and forgets them on delete", async () => {
		const { docker, calls } = fakeDocker([
			[is("container", "inspect"), () => inspected("running")],
			[(args) => args.includes("refs/ytimesy/wip/abcd1234"), () => ({ stdout: `commit ${"a".repeat(40)}\npushed\n` })],
		]);
		const workspaces = createWorkspaces({ docker, runtime: "runc", capacity: 1 });
		const target = parseCheckpointRequest({ remote: "https://github.com/a/b", ref: "refs/ytimesy/wip/abcd1234", token: "t0ken" });
		assert.deepEqual(await workspaces.checkpoint("abcd1234", target), { commit: "a".repeat(40), pushed: true });
		assert.deepEqual(await workspaces.checkpointAll(), [{ id: "abcd1234", commit: "a".repeat(40), pushed: true }]);
		assert.ok(calls.every((call) => !call.args.join(" ").includes("t0ken")));
		await workspaces.remove("abcd1234");
		assert.deepEqual(await workspaces.checkpointAll(), []);
	});

	it("reads a missing file as null", async () => {
		const { docker } = fakeDocker([
			[is("container", "inspect"), () => inspected("running")],
			[is("exec"), () => ({ exitCode: 3 })],
		]);
		assert.deepEqual(await createWorkspaces({ docker, runtime: "runc", capacity: 1 }).read("abcd1234", { path: "/workspace/x" }), { base64: null });
	});
});

describe("shutdown", () => {
	it("checkpoints on a spot notice, polled only when IMDS answers", async () => {
		assert.equal(await watchSpotInterruption({ onNotice() {}, fetcher: async () => { throw new Error("no IMDS"); } }), false);
		const notices = [];
		let polls = 0;
		const fetcher = async (url) => {
			if (url.endsWith("/api/token")) return new Response("token");
			polls += 1;
			return polls < 2 ? new Response("", { status: 404 }) : new Response('{"action":"terminate"}');
		};
		assert.equal(await watchSpotInterruption({ onNotice: (notice) => notices.push(notice), fetcher, intervalMs: 5 }), true);
		while (notices.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
		assert.deepEqual(notices, ['{"action":"terminate"}']);

		const exits = [];
		let checkpoints = 0;
		const shutdown = shutdownOnce({ server: { close() {} }, workspaces: { checkpointAll: async () => [++checkpoints] }, exit: (code) => exits.push(code), log: { log() {} } });
		await Promise.all([shutdown("SIGTERM"), shutdown("spot")]);
		assert.deepEqual([checkpoints, exits], [1, [0]]);
	});
});
