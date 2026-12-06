// Host-side client for guestd (see guestd.mjs for the protocol). A transport is
// an async function that returns a fresh duplex stream to the guest: a unix
// socket in tests, Firecracker's vsock unix socket (with its CONNECT handshake)
// in production. Each request opens its own stream.
import { EventEmitter } from "node:events";
import net from "node:net";
import { Duplex, PassThrough } from "node:stream";
import { FRAME, FrameDecoder, LIMITS, encodeFrame, jsonFrame } from "./guestd.mjs";

export class GuestError extends Error {
	constructor(code, message) {
		super(message);
		this.name = "GuestError";
		this.code = code;
	}
}

const connectSocket = (path, timeoutMs) =>
	new Promise((resolve, reject) => {
		const socket = net.connect(path);
		const timer = setTimeout(() => {
			socket.destroy();
			reject(new GuestError("transport", `connecting to ${path} timed out`));
		}, timeoutMs);
		socket.once("connect", () => {
			clearTimeout(timer);
			socket.off("error", reject);
			resolve(socket);
		});
		socket.once("error", (error) => {
			clearTimeout(timer);
			reject(new GuestError("transport", `cannot connect to ${path} (${error.code ?? error.message})`));
		});
	});

/** A transport that connects straight to a unix socket (guestd's own, in tests and inside the guest). */
export const unixTransport = (path, { timeoutMs = 10_000 } = {}) => () => connectSocket(path, timeoutMs);

/**
 * A transport over Firecracker's vsock: connect to the VM's host-side unix
 * socket, send "CONNECT <port>\n", and wait for "OK <hostPort>\n". Bytes that
 * arrive in the same chunk as the OK line belong to the stream and are kept.
 */
export const firecrackerTransport = (udsPath, port = 5000, { timeoutMs = 10_000 } = {}) => async () => {
	const socket = await connectSocket(udsPath, timeoutMs);
	return new Promise((resolve, reject) => {
		let buffer = Buffer.alloc(0);
		const timer = setTimeout(() => cleanup(new GuestError("transport", "the vsock handshake timed out")), timeoutMs);
		const cleanup = (error, rest) => {
			clearTimeout(timer);
			socket.off("data", onData);
			socket.off("error", onError);
			socket.off("close", onClose);
			socket.pause();
			if (error) {
				socket.destroy();
				return reject(error);
			}
			if (rest?.length) socket.unshift(rest);
			resolve(socket);
		};
		const onData = (chunk) => {
			buffer = Buffer.concat([buffer, chunk]);
			const end = buffer.indexOf("\n");
			if (end < 0) {
				if (buffer.length > 256) cleanup(new GuestError("transport", "the vsock handshake answer is too long"));
				return;
			}
			const line = buffer.subarray(0, end).toString("utf8").trim();
			if (!/^OK \d+$/.test(line)) return cleanup(new GuestError("transport", `the guest refused the vsock connection: ${line || "no answer"}`));
			cleanup(null, buffer.subarray(end + 1));
		};
		const onError = (error) => cleanup(new GuestError("transport", `the vsock socket failed (${error.code ?? error.message})`));
		const onClose = () => cleanup(new GuestError("transport", "the vsock socket closed during the handshake"));
		socket.on("data", onData);
		socket.once("error", onError);
		socket.once("close", onClose);
		socket.write(`CONNECT ${port}\n`);
	});
};

/**
 * One request in flight. Events: stdout, stderr (Buffer), ready, exit, result,
 * error, close. `done` settles with the exit or result, or rejects with a GuestError.
 */
class GuestSession extends EventEmitter {
	constructor(stream) {
		super();
		this.stream = stream;
		this.decoder = new FrameDecoder(LIMITS.maxFrameBytes);
		this.finished = false;
		this.done = new Promise((resolve, reject) => {
			this.resolveDone = resolve;
			this.rejectDone = reject;
		});
		this.done.catch(() => {});
		this.readyPromise = new Promise((resolve, reject) => {
			this.resolveReady = resolve;
			this.rejectReady = reject;
		});
		this.readyPromise.catch(() => {});
		stream.on("data", (chunk) => this.onData(chunk));
		stream.on("error", (error) => this.fail(new GuestError("transport", `the guest connection failed (${error.code ?? error.message})`)));
		stream.on("close", () => {
			this.fail(new GuestError("closed", "the guest connection closed before the request finished"));
			this.emit("close");
		});
		stream.resume();
	}
	onData(chunk) {
		let frames;
		try {
			frames = this.decoder.push(chunk);
		} catch (error) {
			return this.fail(new GuestError("protocol", error.message));
		}
		for (const { type, payload } of frames) {
			switch (type) {
				case FRAME.STDOUT:
					this.emit("stdout", payload);
					break;
				case FRAME.STDERR:
					this.emit("stderr", payload);
					break;
				case FRAME.READY:
					this.resolveReady(JSON.parse(payload.toString("utf8")));
					this.emit("ready");
					break;
				case FRAME.EXIT:
				case FRAME.RESULT: {
					const value = JSON.parse(payload.toString("utf8"));
					this.finished = true;
					this.resolveReady(value);
					this.resolveDone(value);
					this.emit(type === FRAME.EXIT ? "exit" : "result", value);
					break;
				}
				case FRAME.ERROR: {
					const { code, message } = JSON.parse(payload.toString("utf8"));
					this.fail(new GuestError(code ?? "error", message ?? "guest error"));
					break;
				}
				default:
					this.fail(new GuestError("protocol", `unexpected frame 0x${type.toString(16)}`));
			}
		}
	}
	fail(error) {
		if (this.finished) return;
		this.finished = true;
		this.rejectReady(error);
		this.rejectDone(error);
		if (this.listenerCount("error") > 0) this.emit("error", error);
	}
	send(buffer) {
		return this.stream.writable ? this.stream.write(buffer) : false;
	}
	/** Resolves once the stream can take more. */
	drained() {
		return new Promise((resolve) => this.stream.once("drain", resolve));
	}
	async write(data) {
		const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
		for (let at = 0; at < buffer.length; at += LIMITS.chunkBytes) {
			if (!this.send(encodeFrame(FRAME.STDIN, buffer.subarray(at, at + LIMITS.chunkBytes)))) await this.drained();
		}
	}
	end() {
		this.send(encodeFrame(FRAME.STDIN_END));
	}
	resize(cols, rows) {
		this.send(jsonFrame(FRAME.RESIZE, { cols, rows }));
	}
	kill(signal = "SIGTERM") {
		this.send(jsonFrame(FRAME.KILL, { signal }));
	}
	/** Drops the connection; guestd kills what the request started. */
	close() {
		this.stream.destroy();
	}
	/** Feeds stdin from a Buffer, string, Readable or async iterable, then ends it. */
	async feed(input) {
		if (input === undefined || input === null) return this.end();
		if (typeof input === "string" || Buffer.isBuffer(input)) await this.write(input);
		else for await (const chunk of input) await this.write(chunk);
		this.end();
	}
}

export function createGuestClient(transport) {
	const open = async (request) => {
		const stream = await transport();
		const session = new GuestSession(stream);
		stream.write(jsonFrame(FRAME.REQ, request));
		return session;
	};

	/** Sends a request and returns its session without waiting for anything. */
	const start = (request) => open(request);

	const text = (buffers, encoding) => (encoding === "buffer" ? Buffer.concat(buffers) : Buffer.concat(buffers).toString(encoding));

	async function exec(request, { stdin, encoding = "utf8" } = {}) {
		const { stdin: inline, ...rest } = request;
		const session = await open({ op: "exec", ...rest });
		const out = [];
		const err = [];
		session.on("stdout", (chunk) => out.push(chunk));
		session.on("stderr", (chunk) => err.push(chunk));
		const guard = setTimeout(
			() => session.fail(new GuestError("timeout", "the guest did not answer in time")),
			(request.timeoutMs ?? LIMITS.defaultExecMs) + 30_000,
		);
		try {
			session.feed(stdin ?? inline).catch(() => {});
			const exit = await session.done;
			return {
				stdout: text(out, encoding),
				stderr: text(err, encoding),
				exitCode: exit.exitCode,
				signal: exit.signal ?? null,
				timedOut: Boolean(exit.timedOut),
				truncated: Boolean(exit.truncated),
				stdoutTruncated: Boolean(exit.stdoutTruncated),
				stderrTruncated: Boolean(exit.stderrTruncated),
			};
		} finally {
			clearTimeout(guard);
			session.close();
		}
	}

	/** A terminal: resolves once guestd has started it. */
	async function pty(request) {
		const session = await open({ op: "pty", ...request });
		try {
			await session.readyPromise;
		} catch (error) {
			session.close();
			throw error;
		}
		return session;
	}

	/** A byte stream to a port on the guest's own loopback. */
	async function connect(port) {
		const session = await open({ op: "connect", port });
		try {
			await session.readyPromise;
		} catch (error) {
			session.close();
			throw error;
		}
		const duplex = new Duplex({
			read() {
				session.stream.resume();
			},
			write(chunk, _encoding, callback) {
				session.write(chunk).then(() => callback(), callback);
			},
			final(callback) {
				session.end();
				callback();
			},
			destroy(error, callback) {
				session.close();
				callback(error);
			},
		});
		session.on("stdout", (chunk) => {
			if (!duplex.push(chunk)) session.stream.pause();
		});
		session.on("exit", () => duplex.push(null));
		session.on("error", (error) => duplex.destroy(error));
		session.on("close", () => {
			duplex.push(null);
		});
		duplex.once("close", () => session.close());
		return duplex;
	}

	/** Extracts a tar stream (Buffer, Readable or iterable) into `dir`, creating it. */
	async function tarIn(dir, input, { user } = {}) {
		const session = await open({ op: "tar_in", dir, user });
		const err = [];
		session.on("stderr", (chunk) => err.push(chunk));
		try {
			session.feed(input).catch(() => {});
			const exit = await session.done;
			if (exit.exitCode !== 0) throw new GuestError("exec", `tar extract failed (${exit.exitCode}): ${Buffer.concat(err).toString("utf8").trim()}`);
		} finally {
			session.close();
		}
	}

	/** Packs `paths` (default the whole directory) of `dir` as a readable tar stream. */
	async function tarOut(dir, { paths, user } = {}) {
		const session = await open({ op: "tar_out", dir, paths, user });
		const out = new PassThrough();
		const err = [];
		session.on("stderr", (chunk) => err.push(chunk));
		session.on("stdout", (chunk) => {
			if (!out.write(chunk)) {
				session.stream.pause();
				out.once("drain", () => session.stream.resume());
			}
		});
		session.on("exit", (exit) => {
			if (exit.exitCode === 0) out.end();
			else out.destroy(new GuestError("exec", `tar pack failed (${exit.exitCode}): ${Buffer.concat(err).toString("utf8").trim()}`));
			session.close();
		});
		session.on("error", (error) => out.destroy(error));
		out.once("close", () => session.close());
		session.end();
		return out;
	}

	async function oneShot(request) {
		const session = await open(request);
		try {
			return await session.done;
		} finally {
			session.close();
		}
	}

	return {
		start,
		exec,
		pty,
		connect,
		tarIn,
		tarOut,
		ping: () => oneShot({ op: "ping" }),
		sync: () => oneShot({ op: "sync" }),
		setClock: (unixMs = Date.now()) => oneShot({ op: "setclock", unixMs }),
		/** Drops the guest's caches and reports its free memory ({ memFreeMiB, memAvailableMiB, memTotalMiB }). */
		trim: () => oneShot({ op: "trim" }),
		shutdown: () => oneShot({ op: "shutdown" }),
	};
}

