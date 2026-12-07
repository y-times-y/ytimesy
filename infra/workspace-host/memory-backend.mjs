// An in-memory Backend (backend.mjs) for tests: workspaces live in a Map and every call is recorded.
import { PassThrough } from "node:stream";

export const raw = (stdout = "", { stderr = "", exitCode = 0, killed = false, truncated = false } = {}) => ({
	stdout: Buffer.from(stdout),
	stderr: Buffer.from(stderr),
	exitCode,
	killed,
	truncated,
	stdoutTruncated: truncated,
});

/** A Backend that keeps workspaces in a Map and records every call. */
export function memoryBackend({ execResult, readResult, checkpointResult } = {}) {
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
