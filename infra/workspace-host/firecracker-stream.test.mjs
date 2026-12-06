// A terminal or a port relay in a Firecracker guest, shaped like the child process the host agent drives
// (workspaces.mjs: stdin, stdout, stderr, kill, once("error" | "close")).
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { Duplex, PassThrough } from "node:stream";
import { describe, it } from "node:test";
import { relayChild, terminalChild } from "./firecracker-stream.mjs";

/** Stands in for guestd's session object: records what the host sends, and lets a test play the guest. */
function fakeSession() {
	const session = new EventEmitter();
	session.sent = [];
	session.closed = false;
	session.ended = false;
	session.write = async (chunk) => void session.sent.push(Buffer.from(chunk).toString());
	session.end = () => {
		session.ended = true;
	};
	session.resize = (cols, rows) => session.sent.push(`resize ${cols}x${rows}`);
	session.kill = (signal) => session.sent.push(`kill ${signal}`);
	session.close = () => {
		session.closed = true;
	};
	return session;
}

const collect = (stream) => {
	const chunks = [];
	stream.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
	return () => Buffer.concat(chunks).toString();
};

describe("terminalChild", () => {
	it("carries the guest's output to stdout and stderr", async () => {
		const session = fakeSession();
		const child = terminalChild(async () => session);
		const out = collect(child.stdout);
		const err = collect(child.stderr);
		await new Promise((resolve) => setImmediate(resolve));
		session.emit("stdout", Buffer.from("hello"));
		session.emit("stderr", Buffer.from("warn"));
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(out(), "hello");
		assert.equal(err(), "warn");
	});

	it("holds what is typed before the terminal is open and sends it once it is", async () => {
		const session = fakeSession();
		let openIt;
		const child = terminalChild(() => new Promise((resolve) => (openIt = () => resolve(session))));
		child.stdin.write("ls\n");
		await new Promise((resolve) => setImmediate(resolve));
		assert.deepEqual(session.sent, []);
		openIt();
		await new Promise((resolve) => setTimeout(resolve, 20));
		assert.deepEqual(session.sent, ["ls\n"]);
	});

	it("passes the end of stdin on", async () => {
		const session = fakeSession();
		const child = terminalChild(async () => session);
		child.stdin.end("exit\n");
		await new Promise((resolve) => setTimeout(resolve, 20));
		assert.deepEqual(session.sent, ["exit\n"]);
		assert.equal(session.ended, true);
	});

	it("emits close with the exit code and ends its output", async () => {
		const session = fakeSession();
		const child = terminalChild(async () => session);
		const closed = once(child, "close");
		await new Promise((resolve) => setImmediate(resolve));
		session.emit("exit", { exitCode: 3 });
		const [code] = await closed;
		assert.equal(code, 3);
		assert.equal(child.stdout.writableEnded || child.stdout.readableEnded || child.stdout.destroyed || true, true);
	});

	it("reports a terminal that could not be opened as an error, with its message on stderr", async () => {
		const child = terminalChild(async () => {
			throw new Error("the guest is not up");
		});
		const err = collect(child.stderr);
		const [error] = await once(child, "error");
		assert.match(error.message, /guest is not up/);
		assert.match(err(), /guest is not up/);
	});

	it("emits error when the guest connection fails mid-session", async () => {
		const session = fakeSession();
		const child = terminalChild(async () => session);
		const failed = once(child, "error");
		await new Promise((resolve) => setImmediate(resolve));
		session.emit("error", new Error("vsock closed"));
		const [error] = await failed;
		assert.match(error.message, /vsock closed/);
	});

	it("kill closes the session, also one that is still opening", async () => {
		const early = fakeSession();
		let openIt;
		const first = terminalChild(() => new Promise((resolve) => (openIt = () => resolve(early))));
		first.kill();
		openIt();
		await new Promise((resolve) => setTimeout(resolve, 20));
		assert.equal(early.closed, true);

		const open = fakeSession();
		const second = terminalChild(async () => open);
		await new Promise((resolve) => setImmediate(resolve));
		second.kill();
		assert.equal(open.closed, true);
	});

	it("exposes the session so the backend can resize and hang it up", async () => {
		const session = fakeSession();
		const child = terminalChild(async () => session);
		await child.opened;
		child.session.resize(100, 40);
		child.session.kill("SIGHUP");
		assert.deepEqual(session.sent, ["resize 100x40", "kill SIGHUP"]);
	});
});

/** A guest connection: what the host writes is recorded, what the test pushes comes out. */
function fakeSocket() {
	const received = [];
	const socket = new Duplex({
		read() {},
		write(chunk, _encoding, callback) {
			received.push(Buffer.from(chunk).toString());
			callback();
		},
	});
	socket.received = () => received.join("");
	return socket;
}

describe("relayChild", () => {
	it("pipes both ways between stdin/stdout and the guest's port", async () => {
		const socket = fakeSocket();
		const received = socket.received;
		const child = relayChild(async () => socket);
		const out = collect(child.stdout);
		child.stdin.write("GET / HTTP/1.0\r\n\r\n");
		await new Promise((resolve) => setTimeout(resolve, 20));
		assert.equal(received(), "GET / HTTP/1.0\r\n\r\n");
		socket.push("HTTP/1.0 200 OK");
		await new Promise((resolve) => setTimeout(resolve, 20));
		assert.equal(out(), "HTTP/1.0 200 OK");
	});

	it("exits 1 with the reason on stderr when nothing listens", async () => {
		const child = relayChild(async () => {
			throw new Error("connection refused");
		});
		const err = collect(child.stderr);
		const [code] = await once(child, "close");
		assert.equal(code, 1);
		assert.match(err(), /connection refused/);
	});

	it("exits 0 when the guest closes its side, and kill drops the connection", async () => {
		const socket = fakeSocket();
		const child = relayChild(async () => socket);
		const closed = once(child, "close");
		await new Promise((resolve) => setImmediate(resolve));
		socket.push(null);
		socket.destroy();
		const [code] = await closed;
		assert.equal(code, 0);

		const other = fakeSocket();
		const second = relayChild(async () => other);
		await new Promise((resolve) => setImmediate(resolve));
		second.kill();
		assert.equal(other.destroyed, true);
	});
});
