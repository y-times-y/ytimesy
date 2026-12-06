// Tests for guestd and its host-side client, over a real unix socket: the same
// protocol Firecracker's vsock carries, minus the vsock itself.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { FRAME, FrameDecoder, ProtocolError, createGuestServer, encodeFrame, parsePasswd } from "./guestd.mjs";
import { GuestError, createGuestClient, firecrackerTransport, unixTransport } from "./client.mjs";

const hasPython = spawnSync("python3", ["--version"]).status === 0;
const dir = mkdtempSync(join(tmpdir(), "gd-"));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const alive = (pid) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};
const waitFor = async (check, ms = 5000) => {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (await check()) return true;
		await sleep(25);
	}
	return false;
};

const calls = [];
let guest;
let socketPath;
let client;

before(async () => {
	socketPath = join(dir, "g.sock");
	guest = createGuestServer({
		killAfterMs: 300,
		requestTimeoutMs: 400,
		maxSessions: 64,
		setClock: async (ms) => void calls.push(["setClock", ms]),
		syncDisks: async () => void calls.push(["sync"]),
		trimMemory: async () => void calls.push(["trim"]),
		powerOff: async () => void calls.push(["powerOff"]),
	});
	await guest.listen(socketPath);
	client = createGuestClient(unixTransport(socketPath));
});
after(async () => {
	await guest.close();
	rmSync(dir, { recursive: true, force: true });
});

describe("frames", () => {
	it("round-trips frames split at any byte", () => {
		const frame = encodeFrame(FRAME.STDOUT, Buffer.from("hello"));
		const decoder = new FrameDecoder();
		const seen = [];
		for (const byte of frame) seen.push(...decoder.push(Buffer.from([byte])));
		assert.equal(seen.length, 1);
		assert.equal(seen[0].type, FRAME.STDOUT);
		assert.equal(seen[0].payload.toString(), "hello");
	});
	it("rejects an oversized frame before buffering it", () => {
		const decoder = new FrameDecoder(1024);
		const header = Buffer.alloc(5);
		header.writeUInt8(FRAME.STDIN, 0);
		header.writeUInt32BE(1025, 1);
		assert.throws(() => decoder.push(header), ProtocolError);
	});
});

describe("exec", () => {
	it("returns stdout, stderr and the exit code", async () => {
		const result = await client.exec({ command: "echo out; echo err >&2; exit 7" });
		assert.equal(result.stdout, "out\n");
		assert.equal(result.stderr, "err\n");
		assert.equal(result.exitCode, 7);
		assert.equal(result.timedOut, false);
		assert.equal(result.truncated, false);
	});
	it("runs a login shell in the given directory with the given environment", async () => {
		const result = await client.exec({ command: 'pwd; echo "$GREETING"', cwd: dir, env: { GREETING: "hi there" } });
		assert.equal(result.stdout, `${dir}\nhi there\n`);
		assert.equal(result.exitCode, 0);
	});
	it("treats a missing directory as an ordinary failed command", async () => {
		const result = await client.exec({ command: "echo never", cwd: join(dir, "missing") });
		assert.equal(result.exitCode, 1);
		assert.equal(result.stdout, "");
		assert.match(result.stderr, /No such file or directory/);
	});
	it("runs an argv without a shell", async () => {
		const result = await client.exec({ argv: ["printf", "%s|%s", "a b", "$HOME"] });
		assert.equal(result.stdout, "a b|$HOME");
	});
	it("reports a command that was killed by a signal", async () => {
		const result = await client.exec({ command: "kill -9 $$" });
		assert.equal(result.exitCode, 137);
		assert.equal(result.signal, "SIGKILL");
		assert.equal(result.timedOut, false);
	});
	it("times out, kills the whole process group, and reports timedOut with no exit code", async () => {
		const pidFile = join(dir, "timeout.pid");
		const started = Date.now();
		const result = await client.exec({ command: `sleep 30 & echo $! > ${pidFile}; wait`, timeoutMs: 300 });
		assert.equal(result.timedOut, true);
		assert.equal(result.exitCode, null);
		assert.ok(Date.now() - started < 3000, "returned promptly");
		const pid = Number(readFileSync(pidFile, "utf8"));
		assert.ok(await waitFor(() => !alive(pid)), "the background child died with its group");
	});
	it("escalates to SIGKILL after the grace period when SIGTERM is ignored", async () => {
		const started = Date.now();
		const result = await client.exec({ command: "trap '' TERM; while true; do sleep 0.1; done", timeoutMs: 200 });
		assert.equal(result.timedOut, true);
		const elapsed = Date.now() - started;
		assert.ok(elapsed >= 450 && elapsed < 4000, `took ${elapsed} ms`);
	});
	it("keeps the first 8 MiB of each stream and flags the rest, without killing the command", async () => {
		const result = await client.exec({ command: "head -c 9437184 /dev/zero; echo done >&2" });
		assert.equal(result.stdout.length, 8 * 1024 * 1024);
		assert.equal(result.stdoutTruncated, true);
		assert.equal(result.stderrTruncated, false);
		assert.equal(result.truncated, true);
		assert.equal(result.stderr, "done\n");
		assert.equal(result.exitCode, 0);
	});
	it("honours a smaller per-request output cap", async () => {
		const result = await client.exec({ command: "head -c 5000 /dev/zero", maxOutputBytes: 1000 });
		assert.equal(result.stdout.length, 1000);
		assert.equal(result.truncated, true);
	});
	it("streams 20 MiB of stdin through without loss", async () => {
		const size = 20 * 1024 * 1024;
		const payload = Buffer.alloc(size);
		for (let i = 0; i < size; i += 4096) payload.writeUInt32LE(i, i);
		const result = await client.exec({ command: "sha256sum | cut -d' ' -f1", stdin: payload, timeoutMs: 60_000 });
		assert.equal(result.stdout.trim(), createHash("sha256").update(payload).digest("hex"));
	});
	it("ends stdin on its own when none is given", async () => {
		const result = await client.exec({ command: "cat; echo eof" });
		assert.equal(result.stdout, "eof\n");
	});
	it("kills a running command on request", async () => {
		const session = await client.start({ op: "exec", command: "sleep 30" });
		await sleep(100);
		session.kill("SIGKILL");
		const exit = await session.done;
		assert.equal(exit.signal, "SIGKILL");
		assert.equal(exit.exitCode, 137);
	});
	it("refuses a signal it does not know", async () => {
		const session = await client.start({ op: "exec", command: "sleep 30" });
		await sleep(50);
		session.kill("SIGFOO");
		await assert.rejects(session.done, (error) => error instanceof GuestError && error.code === "invalid");
		session.close();
	});
	it("runs many commands at once", async () => {
		const started = Date.now();
		const results = await Promise.all(
			Array.from({ length: 30 }, (_, i) => client.exec({ command: `sleep 0.3; echo job-${i}` })),
		);
		results.forEach((result, i) => assert.equal(result.stdout, `job-${i}\n`));
		assert.ok(Date.now() - started < 5000, "ran in parallel, not in a line");
	});
	it("kills the command when the client goes away", async () => {
		const pidFile = join(dir, "gone.pid");
		const session = await client.start({ op: "exec", command: `echo $$ > ${pidFile}; exec sleep 30` });
		assert.ok(await waitFor(() => existsSync(pidFile)));
		const pid = Number(readFileSync(pidFile, "utf8"));
		session.close();
		assert.ok(await waitFor(() => !alive(pid), 4000), "the orphaned command was killed");
	});
	it("does not hang on a background process that keeps the pipes open", async () => {
		const started = Date.now();
		const result = await client.exec({ command: "(sleep 5 >/dev/null 2>&1 &) ; echo fast" });
		assert.equal(result.stdout, "fast\n");
		assert.ok(Date.now() - started < 3000);
	});
	it("validates the request", async () => {
		for (const bad of [
			{ command: "" },
			{ command: "a\0b" },
			{ command: "true", timeoutMs: 0 },
			{ command: "true", timeoutMs: 900_001 },
			{ command: "true", env: { "BAD-NAME": "x" } },
			{ command: "true", env: { GOOD: "a\0b" } },
			{ command: "true", cwd: "relative/path" },
			{ argv: [] },
			{ argv: ["ok", 3] },
			{},
		]) {
			await assert.rejects(client.exec(bad), (error) => error instanceof GuestError && error.code === "invalid", JSON.stringify(bad));
		}
	});
});

describe("pty", { skip: !hasPython && "python3 is not installed" }, () => {
	const collect = (session) => {
		let text = "";
		session.on("stdout", (chunk) => {
			text += chunk.toString("utf8");
		});
		return () => text;
	};
	it("gives the command a terminal of the requested size and follows a resize", async () => {
		const session = await client.pty({ command: "stty size; read line; stty size; echo got:$line", cols: 100, rows: 30 });
		const text = collect(session);
		assert.ok(await waitFor(() => text().includes("30 100")), `first size: ${JSON.stringify(text())}`);
		session.resize(120, 40);
		await sleep(100);
		session.write(Buffer.from("go\n"));
		const exit = await session.done;
		assert.equal(exit.exitCode, 0);
		assert.match(text(), /40 120/);
		assert.match(text(), /got:go/);
	});
	it("runs as a real terminal", async () => {
		const session = await client.pty({ command: "[ -t 0 ] && [ -t 1 ] && echo tty-ok", cols: 80, rows: 24 });
		const text = collect(session);
		const exit = await session.done;
		assert.equal(exit.exitCode, 0);
		assert.match(text(), /tty-ok/);
	});
	it("carries an environment and a directory", async () => {
		const session = await client.pty({ command: 'pwd; echo "$MARK"', cwd: dir, env: { MARK: "m1" }, cols: 80, rows: 24 });
		const text = collect(session);
		await session.done;
		assert.match(text(), new RegExp(`${dir}[\\s\\S]*m1`));
	});
	it("returns the exit code of the command", async () => {
		const session = await client.pty({ command: "exit 5", cols: 80, rows: 24 });
		const exit = await session.done;
		assert.equal(exit.exitCode, 5);
	});
	it("kills the terminal's process on request", async () => {
		const session = await client.pty({ command: "sleep 30", cols: 80, rows: 24 });
		await sleep(200);
		session.kill("SIGKILL");
		const exit = await session.done;
		assert.equal(exit.exitCode, 137);
	});
	it("hangs up when the client goes away", async () => {
		const pidFile = join(dir, "pty.pid");
		const session = await client.pty({ command: `echo $$ > ${pidFile}; exec sleep 30`, cols: 80, rows: 24 });
		assert.ok(await waitFor(() => existsSync(pidFile)));
		const pid = Number(readFileSync(pidFile, "utf8"));
		session.close();
		assert.ok(await waitFor(() => !alive(pid), 6000), "the terminal's command was hung up");
	});
	it("refuses a size outside 1..1000", async () => {
		await assert.rejects(client.pty({ command: "true", cols: 0, rows: 24 }), (error) => error.code === "invalid");
	});
});

describe("connect (preview port relay)", () => {
	let echo;
	let port;
	before(async () => {
		echo = net.createServer((socket) => socket.on("data", (chunk) => socket.write(Buffer.concat([Buffer.from("echo:"), chunk]))));
		await new Promise((resolve) => echo.listen(0, "127.0.0.1", resolve));
		port = echo.address().port;
	});
	after(() => echo.close());

	it("relays bytes both ways to the guest's loopback", async () => {
		const stream = await client.connect(port);
		const got = new Promise((resolve) => stream.once("data", resolve));
		stream.write("ping");
		assert.equal((await got).toString(), "echo:ping");
		stream.end();
		await new Promise((resolve) => stream.once("close", resolve));
	});
	it("moves a large body in order", async () => {
		const sink = net.createServer((socket) => {
			const hash = createHash("sha256");
			socket.on("data", (chunk) => hash.update(chunk));
			socket.on("end", () => socket.end(hash.digest("hex")));
		});
		await new Promise((resolve) => sink.listen(0, "127.0.0.1", resolve));
		const stream = await client.connect(sink.address().port);
		const body = Buffer.alloc(6 * 1024 * 1024, 7);
		const chunks = [];
		stream.on("data", (chunk) => chunks.push(chunk));
		stream.end(body);
		await new Promise((resolve) => stream.once("close", resolve));
		assert.equal(Buffer.concat(chunks).toString(), createHash("sha256").update(body).digest("hex"));
		sink.close();
	});
	it("reports a port nothing listens on", async () => {
		const closed = net.createServer();
		await new Promise((resolve) => closed.listen(0, "127.0.0.1", resolve));
		const free = closed.address().port;
		await new Promise((resolve) => closed.close(resolve));
		await assert.rejects(client.connect(free), (error) => error instanceof GuestError && error.code === "connect");
	});
	it("refuses a port that is not a port", async () => {
		await assert.rejects(client.connect(0), (error) => error.code === "invalid");
		await assert.rejects(client.connect(70000), (error) => error.code === "invalid");
	});
});

describe("tar", () => {
	it("streams a directory out and back in", async () => {
		const source = join(dir, "tar-src");
		mkdirSync(join(source, "sub"), { recursive: true });
		writeFileSync(join(source, "a.txt"), "alpha");
		writeFileSync(join(source, "sub", "b.bin"), Buffer.alloc(300_000, 9));
		const archive = [];
		for await (const chunk of await client.tarOut(source)) archive.push(chunk);
		const tarball = Buffer.concat(archive);
		assert.ok(tarball.length > 300_000);
		const target = join(dir, "tar-dst", "nested");
		await client.tarIn(target, tarball);
		assert.equal(readFileSync(join(target, "a.txt"), "utf8"), "alpha");
		assert.equal(readFileSync(join(target, "sub", "b.bin")).length, 300_000);
	});
	it("fails a tar-out of a missing directory", async () => {
		await assert.rejects(async () => {
			for await (const _ of await client.tarOut(join(dir, "nope"))) void _;
		}, GuestError);
	});
});

describe("control operations", () => {
	it("pings with uptime and memory", async () => {
		const result = await client.ping();
		assert.equal(result.ok, true);
		assert.ok(result.uptimeSec > 0);
		assert.ok(result.memTotalMiB > 0);
		assert.ok(result.memAvailableMiB > 0);
		assert.equal(typeof result.version, "string");
		assert.equal(result.pid, process.pid);
	});
	it("syncs disks", async () => {
		calls.length = 0;
		assert.deepEqual(await client.sync(), { ok: true });
		assert.deepEqual(calls, [["sync"]]);
	});
	it("trims memory and reports what the guest has free afterwards", async () => {
		calls.length = 0;
		const result = await client.trim();
		assert.equal(result.ok, true);
		assert.deepEqual(calls, [["trim"]]);
		assert.ok(result.memFreeMiB > 0 && result.memTotalMiB > 0 && result.memAvailableMiB > 0);
	});
	it("sets the clock", async () => {
		calls.length = 0;
		await client.setClock(1_800_000_000_000);
		assert.deepEqual(calls, [["setClock", 1_800_000_000_000]]);
	});
	it("syncs, answers, and only then powers off", async () => {
		calls.length = 0;
		const result = await client.shutdown();
		assert.deepEqual(result, { ok: true });
		assert.deepEqual(calls[0], ["sync"]);
		assert.ok(await waitFor(() => calls.some((call) => call[0] === "powerOff")));
	});
});

describe("malformed input", () => {
	const raw = (bytes, { waitMs = 500 } = {}) =>
		new Promise((resolve) => {
			const socket = net.connect(socketPath);
			const decoder = new FrameDecoder(16 * 1024 * 1024);
			const frames = [];
			let closed = false;
			socket.on("data", (chunk) => {
				try {
					frames.push(...decoder.push(chunk));
				} catch {}
			});
			socket.on("close", () => {
				closed = true;
			});
			socket.on("error", () => {});
			socket.on("connect", () => {
				if (bytes) socket.write(bytes);
			});
			setTimeout(() => {
				socket.destroy();
				resolve({ frames, closed });
			}, waitMs);
		});
	const errorOf = (frames) => frames.find((frame) => frame.type === FRAME.ERROR);

	it("answers an oversized frame with an error and closes", async () => {
		const header = Buffer.alloc(5);
		header.writeUInt8(FRAME.REQ, 0);
		header.writeUInt32BE(0x7fffffff, 1);
		const { frames } = await raw(header);
		assert.equal(JSON.parse(errorOf(frames).payload).code, "protocol");
	});
	it("answers a first frame that is not a request", async () => {
		const { frames } = await raw(encodeFrame(FRAME.STDIN, Buffer.from("x")));
		assert.equal(JSON.parse(errorOf(frames).payload).code, "protocol");
	});
	it("answers invalid JSON", async () => {
		const { frames } = await raw(encodeFrame(FRAME.REQ, Buffer.from("{nope")));
		assert.equal(JSON.parse(errorOf(frames).payload).code, "invalid");
	});
	it("answers an unknown operation", async () => {
		const { frames } = await raw(encodeFrame(FRAME.REQ, Buffer.from(JSON.stringify({ op: "format-disk" }))));
		assert.equal(JSON.parse(errorOf(frames).payload).code, "invalid");
	});
	it("answers an unknown frame type", async () => {
		const header = Buffer.alloc(5);
		header.writeUInt8(0x42, 0);
		const { frames } = await raw(header);
		assert.equal(JSON.parse(errorOf(frames).payload).code, "protocol");
	});
	it("answers a second request on the same connection", async () => {
		const req = encodeFrame(FRAME.REQ, Buffer.from(JSON.stringify({ op: "exec", command: "sleep 1" })));
		const { frames } = await raw(Buffer.concat([req, req]));
		assert.equal(JSON.parse(errorOf(frames).payload).code, "protocol");
	});
	it("closes a connection that never sends a request", async () => {
		const { frames, closed } = await raw(null, { waitMs: 900 });
		assert.equal(JSON.parse(errorOf(frames).payload).code, "timeout");
		assert.equal(closed, true);
	});
	it("survives a frame cut off mid-way, and serves the next client", async () => {
		const frame = encodeFrame(FRAME.REQ, Buffer.from(JSON.stringify({ op: "exec", command: "echo hi" })));
		await raw(frame.subarray(0, frame.length - 3), { waitMs: 100 });
		const result = await client.exec({ command: "echo still-here" });
		assert.equal(result.stdout, "still-here\n");
	});
});

describe("limits", () => {
	it("refuses a session over the limit with a busy error", async () => {
		const small = createGuestServer({ maxSessions: 2, requestTimeoutMs: 5000 });
		const path = join(dir, "small.sock");
		await small.listen(path);
		const c = createGuestClient(unixTransport(path));
		const a = await c.start({ op: "exec", command: "sleep 5" });
		const b = await c.start({ op: "exec", command: "sleep 5" });
		await sleep(100);
		await assert.rejects(c.exec({ command: "true" }), (error) => error.code === "busy");
		a.close();
		b.close();
		await small.close();
	});
});

describe("Firecracker vsock handshake", () => {
	// Firecracker exposes a guest vsock port on a host unix socket: the host sends
	// "CONNECT <port>\n" and gets "OK <host-port>\n" before the stream starts.
	const proxy = async (name, reply) => {
		const path = join(dir, name);
		const server = net.createServer((socket) => {
			let buffer = Buffer.alloc(0);
			const onData = (chunk) => {
				buffer = Buffer.concat([buffer, chunk]);
				const end = buffer.indexOf("\n");
				if (end < 0) return;
				socket.off("data", onData);
				const line = buffer.subarray(0, end).toString();
				const rest = buffer.subarray(end + 1);
				calls.push(["handshake", line]);
				if (!reply) return void socket.end("ERR no listener\n");
				const upstream = net.connect(socketPath);
				upstream.once("connect", () => {
					// The OK line and the first bytes of the stream can arrive in one chunk.
					socket.write(`OK ${reply}\n`);
					if (rest.length) upstream.write(rest);
					socket.pipe(upstream);
					upstream.pipe(socket);
				});
				upstream.on("error", () => socket.destroy());
				socket.on("error", () => upstream.destroy());
			};
			socket.on("data", onData);
		});
		await new Promise((resolve) => server.listen(path, resolve));
		return { path, server };
	};

	it("connects through the host unix socket and runs a command", async () => {
		const { path, server } = await proxy("fc.sock", 1073741824);
		calls.length = 0;
		const viaVsock = createGuestClient(firecrackerTransport(path, 5000));
		const result = await viaVsock.exec({ command: "echo via-vsock" });
		assert.equal(result.stdout, "via-vsock\n");
		assert.deepEqual(calls[0], ["handshake", "CONNECT 5000"]);
		server.close();
	});
	it("fails clearly when the guest has no listener", async () => {
		const { path, server } = await proxy("fc-none.sock", null);
		const viaVsock = createGuestClient(firecrackerTransport(path, 5000));
		await assert.rejects(viaVsock.exec({ command: "true" }), (error) => error instanceof GuestError && error.code === "transport");
		server.close();
	});
});

describe("users", () => {
	it("parses passwd entries", () => {
		const users = parsePasswd("root:x:0:0:root:/root:/bin/bash\nagent:x:1000:1000::/home/agent:/bin/bash\n# comment\n\nbad:line\n");
		assert.deepEqual(users.get("agent"), { name: "agent", uid: 1000, gid: 1000, home: "/home/agent", shell: "/bin/bash" });
		assert.equal(users.get("root").uid, 0);
		assert.equal(users.has("bad"), false);
	});
	it("runs commands as the default user when guestd is root", { skip: process.getuid?.() !== 0 && "needs root" }, async () => {
		const path = join(dir, "user.sock");
		const asNobody = createGuestServer({ defaultUser: "nobody" });
		await asNobody.listen(path);
		const c = createGuestClient(unixTransport(path));
		const result = await c.exec({ command: "id -u; echo $USER; echo $HOME", cwd: "/tmp" });
		assert.match(result.stdout, /^65534\nnobody\n/);
		const terminal = hasPython ? await c.pty({ command: "id -u", cols: 80, rows: 24 }) : null;
		if (terminal) {
			let text = "";
			terminal.on("stdout", (chunk) => {
				text += chunk;
			});
			await terminal.done;
			assert.match(text, /65534/);
		}
		await asNobody.close();
	});
	it("refuses an unknown user", async () => {
		await assert.rejects(client.exec({ command: "true", user: "no-such-user-here" }), (error) => error.code === "invalid");
	});
});

describe("init script and bridge", () => {
	it("init.sh is valid shell", () => {
		const check = spawnSync("bash", ["-n", join(import.meta.dirname, "init.sh")], { encoding: "utf8" });
		assert.equal(check.status, 0, check.stderr);
	});
	it("init.sh mounts the pseudo filesystems, starts guestd supervised, and keeps the workspace layout", () => {
		const script = readFileSync(join(import.meta.dirname, "init.sh"), "utf8");
		for (const needle of ["mount -t proc", "mount -t sysfs", "ip link set lo up", "guestd.mjs", "--default-user agent", "/workspace", "VSOCK-LISTEN:5000"]) {
			assert.ok(script.includes(needle), `init.sh should contain ${needle}`);
		}
	});
	it("the python bridge forwards a connection to guestd's socket", { skip: !hasPython && "python3 is not installed" }, async () => {
		const listen = join(dir, "bridge.sock");
		const bridge = (await import("node:child_process")).spawn(
			"python3",
			[join(import.meta.dirname, "vsock-bridge.py"), "--unix-listen", listen, "--target", socketPath],
			{ stdio: "ignore" },
		);
		try {
			assert.ok(await waitFor(() => existsSync(listen)), "bridge is listening");
			const viaBridge = createGuestClient(unixTransport(listen));
			const result = await viaBridge.exec({ command: "echo bridged" });
			assert.equal(result.stdout, "bridged\n");
		} finally {
			bridge.kill();
		}
	});
});
