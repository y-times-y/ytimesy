// The backend seam: createWorkspaces drives a Backend (backend.mjs), and Docker is only one of them.
// These tests run it against an in-memory backend that knows nothing about Docker.
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import { BACKEND_METHODS, assertBackend, backendKind } from "./backend.mjs";
import { createDockerBackend } from "./docker.mjs";
import { createWorkspaces } from "./workspaces.mjs";

const raw = (stdout = "", { stderr = "", exitCode = 0, killed = false, truncated = false } = {}) => ({
	stdout: Buffer.from(stdout),
	stderr: Buffer.from(stderr),
	exitCode,
	killed,
	truncated,
	stdoutTruncated: truncated,
});

/** A Backend that keeps workspaces in a Map and records every call. */
function memoryBackend({ execResult, readResult, checkpointResult } = {}) {
	const calls = [];
	const machines = new Map();
	const templates = new Map();
	const record = (name, ...args) => calls.push([name, ...args]);
	const need = (id) => {
		const machine = machines.get(id);
		if (!machine) throw new Error(`no machine ${id}`);
		return machine;
	};
	const backend = {
		kind: "memory",
		runtime: "memory",
		defaultImage: "memory-base",
		diskFreeMiB: () => 400_000,
		async inspect(id) {
			const m = machines.get(id);
			return m ? { id, paused: m.paused, running: m.running, cpu: m.cpu, memoryMiB: m.memoryMiB, diskMiB: m.diskMiB, forkImage: m.forkImage } : null;
		},
		async listIds() {
			return [...machines.keys()];
		},
		async residentIds() {
			return [...machines].filter(([, m]) => m.running || m.paused).map(([id]) => id);
		},
		async create(spec, forkImage) {
			record("create", spec.id, spec.image, forkImage ?? null);
			machines.set(spec.id, { ...spec, running: true, paused: false, forkImage: forkImage ?? null });
		},
		async start(id) {
			record("start", id);
			need(id).running = true;
		},
		async stop(id) {
			record("stop", id);
			Object.assign(need(id), { running: false, paused: false });
		},
		async pause(id) {
			record("pause", id);
			need(id).paused = true;
		},
		async unpause(id) {
			record("unpause", id);
			need(id).paused = false;
		},
		async remove(id) {
			record("remove", id);
			machines.delete(id);
		},
		async removeImage(name) {
			record("removeImage", name);
		},
		async exec(id, request) {
			record("exec", id, request.command);
			return execResult ?? raw(`ran ${request.command}\n`);
		},
		async readFile(id, path) {
			record("readFile", id, path);
			return readResult ?? raw("hello");
		},
		async writeFile(id, { path, bytes, mode }) {
			record("writeFile", id, path, bytes.toString(), mode);
		},
		async checkout(id, checkout, { mirrored }) {
			record("checkout", id, checkout.url, checkout.ref, mirrored);
		},
		async checkpoint(id, target) {
			record("checkpoint", id, target.ref);
			return checkpointResult ?? raw(`commit ${"a".repeat(40)}\npushed\n`);
		},
		async copyMirrorIn(id, hostPath) {
			record("copyMirrorIn", id, hostPath);
		},
		async removeMirror(id) {
			record("removeMirror", id);
		},
		async copyScratch(fromId, toId) {
			record("copyScratch", fromId, toId);
		},
		async commitFork(id, newId, { pauseFirst }) {
			record("commitFork", id, newId, pauseFirst);
			return `fork-${newId}`;
		},
		async commitTemplate(id, name, { pauseFirst }) {
			record("commitTemplate", id, name, pauseFirst);
			templates.set(name, { name, size: "1MB", createdAt: "now" });
			return `template-${name}`;
		},
		async templates() {
			return [...templates.values()];
		},
		async removeTemplate(name) {
			record("removeTemplate", name);
			return templates.delete(name);
		},
		async cpuPercentages() {
			return new Map();
		},
		spawnPty(id, request) {
			record("spawnPty", id, request.command);
			const child = { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill() {}, once() {} };
			return child;
		},
		async resizePty(id, session, cols, rows) {
			record("resizePty", id, cols, rows);
		},
		async hangupPty(id, session, running) {
			record("hangupPty", id, running);
		},
		async address(id) {
			record("address", id);
			return null;
		},
		spawnRelay(id, port) {
			record("spawnRelay", id, port);
			return { stdin: new PassThrough(), stdout: new PassThrough(), kill() {} };
		},
	};
	return { backend, calls, machines };
}

const spec = { id: "abcd1234", cpu: 2, memoryMiB: 4096, diskMiB: 16_384 };
const host = (backend, options = {}) => createWorkspaces({ backend, capacity: 2, memoryAvailableMiB: () => 30_000, ...options });

describe("backend contract", () => {
	it("names every method a backend must have, and rejects one that lacks any", () => {
		const { backend } = memoryBackend();
		assert.doesNotThrow(() => assertBackend(backend));
		for (const method of BACKEND_METHODS) {
			const { [method]: _removed, ...partial } = backend;
			assert.throws(() => assertBackend(partial), new RegExp(method));
		}
	});

	it("selects the runtime from WORKSPACE_HOST_RUNTIME, docker by default", () => {
		assert.equal(backendKind({}), "docker");
		assert.equal(backendKind({ WORKSPACE_HOST_RUNTIME: "" }), "docker");
		assert.equal(backendKind({ WORKSPACE_HOST_RUNTIME: "firecracker" }), "firecracker");
		assert.throws(() => backendKind({ WORKSPACE_HOST_RUNTIME: "lxc" }), /WORKSPACE_HOST_RUNTIME/);
	});

	it("the docker backend meets the contract", () => {
		const backend = createDockerBackend({ docker: async () => raw(), spawnDocker: () => ({}), runtime: "runc" });
		assert.doesNotThrow(() => assertBackend(backend));
		assert.equal(backend.runtime, "runc");
		assert.equal(backend.kind, "docker");
	});
});

describe("the docker backend", () => {
	it("removes a fork's image when its commit fails, as before the seam", async () => {
		const seen = [];
		const docker = async (args) => {
			seen.push(args.slice(0, 2).join(" "));
			return args[0] === "commit" ? raw("", { stderr: "no space", exitCode: 1 }) : raw();
		};
		const backend = createDockerBackend({ docker, spawnDocker: () => ({}), runtime: "runc" });
		await assert.rejects(backend.commitFork("abcd1234", "efgh5678", { pauseFirst: true }), /docker commit failed: no space/);
		assert.deepEqual(seen, ["commit --pause=true", "image rm"]);
	});

	it("answers null for a missing container and throws any other inspect failure", async () => {
		const missing = createDockerBackend({ docker: async () => raw("", { stderr: "Error: No such container: x", exitCode: 1 }), runtime: "runc" });
		assert.equal(await missing.inspect("abcd1234"), null);
		const broken = createDockerBackend({ docker: async () => raw("", { stderr: "daemon down", exitCode: 1 }), runtime: "runc" });
		await assert.rejects(broken.inspect("abcd1234"), /docker inspect failed: daemon down/);
	});
});

describe("createWorkspaces on another backend", () => {
	it("creates, runs, reads, writes and removes without touching Docker", async () => {
		const { backend, calls } = memoryBackend();
		const workspaces = host(backend);
		assert.deepEqual(await workspaces.create(spec), { id: spec.id, state: "running" });
		assert.deepEqual(calls[0], ["create", spec.id, "memory-base", null]);
		const result = await workspaces.exec(spec.id, { command: "echo hi", cwd: "/workspace", timeoutMs: 1000, env: {} });
		assert.deepEqual(result, { stdout: "ran echo hi\n", stderr: "", exitCode: 0, timedOut: false, truncated: false });
		assert.deepEqual(await workspaces.read(spec.id, { path: "/workspace/x" }), { base64: Buffer.from("hello").toString("base64") });
		assert.deepEqual(await workspaces.write(spec.id, { path: "/workspace/x", bytes: Buffer.from("data"), mode: 0o755 }), { ok: true });
		assert.deepEqual(calls.at(-1), ["writeFile", spec.id, "/workspace/x", "data", 0o755]);
		assert.deepEqual(await workspaces.remove(spec.id), { ok: true });
		assert.equal(await workspaces.describe(spec.id).then((d) => d.state), "missing");
	});

	it("reports the backend's runtime in health and counts its resident machines", async () => {
		const { backend } = memoryBackend();
		const workspaces = host(backend);
		await workspaces.create(spec);
		const health = await workspaces.health();
		assert.equal(health.runtime, "memory");
		assert.equal(health.workspaces, 1);
		assert.equal(health.freeSlots, 1);
	});

	it("starts a stopped machine and thaws a paused one before a command", async () => {
		const { backend, calls, machines } = memoryBackend();
		const workspaces = host(backend);
		await workspaces.create(spec);
		await workspaces.pause(spec.id);
		assert.equal(machines.get(spec.id).paused, true);
		await workspaces.exec(spec.id, { command: "true", cwd: "/workspace", timeoutMs: 1000, env: {} });
		assert.ok(calls.some(([name]) => name === "unpause"));
		await backend.stop(spec.id);
		await workspaces.resume(spec.id);
		assert.ok(calls.some(([name]) => name === "start"));
	});

	it("answers 404 for a machine the backend does not know", async () => {
		const { backend } = memoryBackend();
		const workspaces = host(backend);
		await assert.rejects(workspaces.exec("missing01", { command: "true", cwd: "/workspace", timeoutMs: 1000, env: {} }), { status: 404 });
		await assert.rejects(workspaces.fork("missing01", "newid0001"), { status: 404 });
	});

	it("refuses a create when the host is full", async () => {
		const { backend } = memoryBackend();
		const workspaces = host(backend, { capacity: 1 });
		await workspaces.create(spec);
		await assert.rejects(workspaces.create({ ...spec, id: "efgh5678" }), { status: 503 });
	});

	it("maps exit codes from the backend: 3 is a missing file, 124 after the timeout is a timed-out command", async () => {
		const missing = memoryBackend({ readResult: raw("", { exitCode: 3 }) });
		await host(missing.backend).create(spec);
		assert.deepEqual(await host(missing.backend).read(spec.id, { path: "/workspace/x" }), { base64: null });
		const slow = memoryBackend({ execResult: raw("", { killed: true, exitCode: null }) });
		const workspaces = host(slow.backend);
		await workspaces.create(spec);
		const result = await workspaces.exec(spec.id, { command: "sleep 9", cwd: "/workspace", timeoutMs: 1000, env: {} });
		assert.equal(result.timedOut, true);
		assert.equal(result.exitCode, null);
	});

	it("checkpoints and remembers the target for the shutdown checkpoint", async () => {
		const { backend, calls } = memoryBackend();
		const workspaces = host(backend);
		await workspaces.create(spec);
		const target = { remote: "https://example.com/r.git", ref: "refs/ytimesy/x", message: "m" };
		assert.deepEqual(await workspaces.checkpoint(spec.id, target), { commit: "a".repeat(40), pushed: true });
		const all = await workspaces.checkpointAll();
		assert.equal(all.length, 1);
		assert.equal(calls.filter(([name]) => name === "checkpoint").length, 2);
	});

	it("forks from a commit of the source, makes the copy, and copies the scratch directory", async () => {
		const { backend, calls } = memoryBackend();
		const workspaces = host(backend);
		await workspaces.create(spec);
		assert.deepEqual(await workspaces.fork(spec.id, "efgh5678"), { id: "efgh5678", state: "running" });
		assert.deepEqual(calls.find(([name]) => name === "commitFork"), ["commitFork", spec.id, "efgh5678", true]);
		assert.deepEqual(calls.filter(([name]) => name === "create").at(-1), ["create", "efgh5678", "fork-efgh5678", "fork-efgh5678"]);
		assert.ok(calls.some(([name, from, to]) => name === "copyScratch" && from === spec.id && to === "efgh5678"));
	});

	it("a failed fork removes the half-made copy and its image, and rethrows", async () => {
		const { backend, calls } = memoryBackend();
		const original = backend.create;
		backend.create = async (s, forkImage) => {
			if (forkImage) throw new Error("boom");
			return original(s, forkImage);
		};
		const workspaces = host(backend);
		await workspaces.create(spec);
		await assert.rejects(workspaces.fork(spec.id, "efgh5678"), /boom/);
		assert.deepEqual(calls.filter(([name]) => name === "remove" || name === "removeImage").map(([name, id]) => [name, id]), [
			["remove", "efgh5678"],
			["removeImage", "fork-efgh5678"],
		]);
	});

	it("removing a fork also removes its image", async () => {
		const { backend, calls } = memoryBackend();
		const workspaces = host(backend);
		await workspaces.create(spec);
		await workspaces.fork(spec.id, "efgh5678");
		await workspaces.remove("efgh5678");
		assert.deepEqual(calls.at(-1), ["removeImage", "fork-efgh5678"]);
	});

	it("keeps templates as backend images: snapshot, list, remove", async () => {
		const { backend } = memoryBackend();
		const workspaces = host(backend);
		await workspaces.create(spec);
		assert.deepEqual(await workspaces.snapshot(spec.id, { name: "tmpl0001" }), { name: "tmpl0001", image: "template-tmpl0001" });
		assert.deepEqual((await workspaces.templates()).map((t) => t.name), ["tmpl0001"]);
		assert.equal((await workspaces.health()).templates[0], "tmpl0001");
		assert.deepEqual(await workspaces.removeTemplate("tmpl0001"), { removed: true });
		assert.deepEqual(await workspaces.removeTemplate("tmpl0001"), { removed: false });
	});

	it("copies the host's repository mirror in, checks out from it, and removes it", async () => {
		const { backend, calls } = memoryBackend();
		const repoCache = {
			use: async (checkout, work) => {
				await work("/cache/repo");
				return { outcome: "hit" };
			},
		};
		const workspaces = host(backend, { repoCache });
		await workspaces.create({ ...spec, checkout: { url: "https://github.com/o/r", ref: "main" } });
		assert.deepEqual(
			calls.map(([name]) => name),
			["create", "copyMirrorIn", "checkout", "removeMirror"],
		);
		assert.deepEqual(calls[2], ["checkout", spec.id, "https://github.com/o/r", "main", true]);
	});

	it("a failed checkout removes the half-made machine so a retry starts clean", async () => {
		const { backend, calls } = memoryBackend();
		backend.checkout = async () => {
			throw new Error("clone failed");
		};
		const workspaces = host(backend);
		await assert.rejects(workspaces.create({ ...spec, checkout: { url: "https://github.com/o/r", ref: "main" } }), /clone failed/);
		assert.deepEqual(calls.at(-1), ["remove", spec.id]);
	});

	it("stops idle machines through the backend, thawing a paused one first", async () => {
		const { backend, calls } = memoryBackend();
		let time = 0;
		const workspaces = host(backend, { now: () => time });
		await workspaces.create(spec);
		time += 60 * 60_000;
		assert.deepEqual(await workspaces.reapIdle(), { stopped: [spec.id] });
		assert.deepEqual(
			calls.slice(-2).map(([name]) => name),
			["unpause", "stop"],
		);
	});

	it("opens a terminal through the backend and hangs it up on close", async () => {
		const { backend, calls } = memoryBackend();
		const workspaces = host(backend);
		await workspaces.create(spec);
		const pty = await workspaces.openPty(spec.id, { session: "s1", cols: 80, rows: 24, cwd: "/workspace", command: "bash" });
		await pty.resize(100, 30);
		await pty.close();
		assert.deepEqual(
			calls.filter(([name]) => /Pty/.test(name)).map(([name]) => name),
			["spawnPty", "resizePty", "hangupPty"],
		);
	});

	it("answers 502 when the backend gives a workspace no network address", async () => {
		const { backend } = memoryBackend();
		const workspaces = host(backend);
		await workspaces.create(spec);
		await assert.rejects(workspaces.connectPort(spec.id, 3000), { status: 502 });
	});
});

describe("admission follows the backend's own memory view when it has one", () => {
	it("counts whole-machine reservations against a backend's pool (huge pages), not 768 MiB each", async () => {
		const { backend } = memoryBackend();
		backend.memoryAdmission = () => ({ availableMiB: 40_000, perWorkspaceMiB: 8192 });
		const workspaces = createWorkspaces({ backend });
		const health = await workspaces.health();
		assert.equal(health.freeSlots, 4);
		assert.equal(health.memoryAvailableMiB, 40_000 + 4096);
	});

	it("uses the host's available memory as before when the backend has no view", async () => {
		const { backend } = memoryBackend();
		const workspaces = createWorkspaces({ backend, memoryAvailableMiB: () => 20_000 });
		assert.equal((await workspaces.health()).freeSlots, Math.floor((20_000 - 4096) / 768));
	});
});
