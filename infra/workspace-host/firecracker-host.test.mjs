// The real seams under the Firecracker backend, run for real (no VM needed): commands, a detached process,
// Firecracker's API over a unix socket, process checks and the repository mirror's tar stream.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { commandRunner, firecrackerApi, killPid, pidAlive, readProc, sleep, spawnTarStream, spawnVmProcess } from "./firecracker-host.mjs";

const scratch = () => mkdtempSync(join(tmpdir(), "fc-host-"));

describe("commandRunner", () => {
	const run = commandRunner();

	it("answers stdout, stderr and the exit code", async () => {
		const result = await run("node", ["-e", "process.stdout.write('out');process.stderr.write('err');process.exit(3)"]);
		assert.equal(result.stdout.toString(), "out");
		assert.equal(result.stderr.toString(), "err");
		assert.equal(result.exitCode, 3);
	});

	it("passes input on stdin, not in the argument list", async () => {
		const result = await run("node", ["-e", "process.stdin.pipe(process.stdout)"], { input: Buffer.from("secret") });
		assert.equal(result.stdout.toString(), "secret");
	});

	it("answers exit 127 and the reason for a command that cannot start", async () => {
		const result = await run("definitely-not-a-command-xyz", []);
		assert.equal(result.exitCode, 127);
		assert.match(result.stderr.toString(), /could not start/);
	});

	it("kills a command at its timeout", async () => {
		const started = Date.now();
		const result = await run("node", ["-e", "setTimeout(() => {}, 10000)"], { timeoutMs: 200 });
		assert.ok(Date.now() - started < 3000);
		assert.notEqual(result.exitCode, 0);
	});

	it("keeps only what it is allowed to of a long output", async () => {
		const result = await run("node", ["-e", "process.stdout.write('x'.repeat(100000))"], { maxOutput: 1000 });
		assert.ok(result.stdout.length >= 1000 && result.stdout.length < 100000);
	});
});

describe("spawnVmProcess", () => {
	it("starts a detached process whose output goes to its log, and which a later look finds by pid", async () => {
		const dir = scratch();
		try {
			const log = join(dir, "fc.log");
			const { pid } = spawnVmProcess("node", ["-e", "console.log('serial output'); setTimeout(() => {}, 400)"], { logPath: log });
			assert.ok(Number.isInteger(pid) && pid > 0);
			assert.equal(pidAlive(pid), true);
			assert.match(await readProc(`/proc/${process.pid}/stat`).catch(() => "(no /proc here)"), /\(|no \/proc/);
			await sleep(900);
			assert.match(readFileSync(log, "utf8"), /serial output/);
			assert.equal(pidAlive(pid), false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("throws for a program that does not exist", () => {
		const dir = scratch();
		try {
			assert.throws(() => spawnVmProcess("definitely-not-firecracker-xyz", [], { logPath: join(dir, "fc.log") }), /could not start/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("pidAlive and killPid", () => {
	it("tells a live process from a gone one", () => {
		assert.equal(pidAlive(process.pid), true);
		assert.equal(pidAlive(2_000_000_000), false);
		assert.equal(pidAlive(null), false);
	});

	it("never signals pid 0 or a negative id (those name process groups)", () => {
		killPid(0, "SIGKILL");
		killPid(-1, "SIGKILL");
		killPid(undefined, "SIGKILL");
		assert.equal(pidAlive(process.pid), true);
	});
});

describe("firecrackerApi", () => {
	const serve = async (handler) => {
		const dir = scratch();
		const socketPath = join(dir, "api.sock");
		const server = http.createServer(handler);
		await new Promise((resolve) => server.listen(socketPath, resolve));
		return { socketPath, close: async () => (server.close(), rmSync(dir, { recursive: true, force: true })) };
	};

	it("sends JSON and answers the status and parsed body", async () => {
		const seen = [];
		const api = await serve((request, response) => {
			const chunks = [];
			request.on("data", (chunk) => chunks.push(chunk));
			request.on("end", () => {
				seen.push([request.method, request.url, Buffer.concat(chunks).toString()]);
				if (request.method === "GET") {
					response.writeHead(200, { "Content-Type": "application/json" });
					return response.end(JSON.stringify({ state: "Paused" }));
				}
				response.writeHead(204);
				response.end();
			});
		});
		try {
			assert.deepEqual(await firecrackerApi(api.socketPath, "GET", "/"), { status: 200, body: { state: "Paused" } });
			assert.deepEqual(await firecrackerApi(api.socketPath, "PATCH", "/vm", { state: "Resumed" }), { status: 204, body: null });
			assert.deepEqual(seen, [["GET", "/", ""], ["PATCH", "/vm", '{"state":"Resumed"}']]);
		} finally {
			await api.close();
		}
	});

	it("answers an error status with Firecracker's fault message", async () => {
		const api = await serve((_request, response) => {
			response.writeHead(400, { "Content-Type": "application/json" });
			response.end(JSON.stringify({ fault_message: "bad state" }));
		});
		try {
			assert.deepEqual(await firecrackerApi(api.socketPath, "PATCH", "/vm", { state: "x" }), { status: 400, body: { fault_message: "bad state" } });
		} finally {
			await api.close();
		}
	});

	it("answers the caller at the timeout but keeps the connection open for the late reply: closing it killed the VMM with SIGPIPE", async () => {
		let closedBeforeReply = null;
		const api = await serve((request, response) => {
			request.resume();
			request.on("end", () => {
				let closed = false;
				request.socket.on("close", () => (closed = true));
				setTimeout(() => {
					closedBeforeReply = closed;
					response.writeHead(204);
					response.end();
				}, 300);
			});
		});
		try {
			await assert.rejects(firecrackerApi(api.socketPath, "PATCH", "/vm", { state: "Paused" }, { timeoutMs: 100 }), /timed out/);
			await sleep(500);
			assert.equal(closedBeforeReply, false);
		} finally {
			await api.close();
		}
	});

	it("rejects when nothing listens, and when the answer is too slow", async () => {
		await assert.rejects(firecrackerApi(join(tmpdir(), "fc-no-such.sock"), "GET", "/"), (error) => error.code === "ENOENT");
		const api = await serve(() => {});
		try {
			await assert.rejects(firecrackerApi(api.socketPath, "GET", "/", undefined, { timeoutMs: 100 }), /timed out/);
		} finally {
			await api.close();
		}
	});
});

describe("spawnTarStream", () => {
	it("streams the directory's contents as a tar", async () => {
		const dir = scratch();
		try {
			mkdirSync(join(dir, "objects"));
			writeFileSync(join(dir, "HEAD"), "ref: refs/heads/main\n");
			const chunks = [];
			for await (const chunk of spawnTarStream(dir)) chunks.push(chunk);
			const tar = Buffer.concat(chunks).toString("latin1");
			assert.ok(tar.includes("HEAD") && tar.includes("objects/"));
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
