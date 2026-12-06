// Terminals and port relays in a Firecracker guest, shaped like the child process the host agent drives
// (workspaces.mjs openPty / relayToLoopback): stdin, stdout, stderr, kill(), and "error" and "close" events.
// The guest side is a guestd session (guestd/client.mjs); it is opened asynchronously, and what the caller
// types in the meantime waits in stdin.
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

class GuestChild extends EventEmitter {
	constructor() {
		super();
		this.stdin = new PassThrough();
		this.stdout = new PassThrough();
		this.stderr = new PassThrough();
		this.session = null;
		this.killed = false;
		this.settled = false;
		/** Settles once the guest side is open (or has failed). */
		this.opened = Promise.resolve();
	}

	finish(code) {
		if (this.settled) return;
		this.settled = true;
		this.stdout.end();
		this.stderr.end();
		this.emit("close", code, null);
	}

	fail(error, { code } = {}) {
		if (this.settled) return;
		this.stderr.write(`${error?.message ?? error}\n`);
		if (code === undefined) {
			this.settled = true;
			this.stdout.end();
			this.stderr.end();
			// An error with a listener is the host's signal to give up; without one it must not crash the agent.
			if (this.listenerCount("error") > 0) this.emit("error", error instanceof Error ? error : new Error(String(error)));
		} else this.finish(code);
	}

	kill() {
		this.killed = true;
		this.session?.close();
	}
}

/** A terminal: `open` answers a guestd pty session (guest.pty(...)). Exit code goes out on "close". */
export function terminalChild(open) {
	const child = new GuestChild();
	child.opened = (async () => {
		let session;
		try {
			session = await open();
		} catch (error) {
			return child.fail(error);
		}
		child.session = session;
		if (child.killed) return session.close();
		session.on("stdout", (chunk) => child.stdout.write(chunk));
		session.on("stderr", (chunk) => child.stderr.write(chunk));
		session.on("exit", (exit) => child.finish(exit?.exitCode ?? null));
		session.on("error", (error) => child.fail(error));
		(async () => {
			try {
				for await (const chunk of child.stdin) await session.write(chunk);
				session.end();
			} catch {
				// the session went away; its own events report it
			}
		})();
	})();
	return child;
}

/**
 * A relay to a port on the guest's own loopback: `connect` answers a duplex stream (guest.connect(port)).
 * Exits 1 with the reason on stderr when nothing listens (as the container's relay script does), 0 when the
 * guest closes its side.
 */
export function relayChild(connect) {
	const child = new GuestChild();
	child.opened = (async () => {
		let socket;
		try {
			socket = await connect();
		} catch (error) {
			return child.fail(error, { code: 1 });
		}
		child.session = { close: () => socket.destroy() };
		if (child.killed) return socket.destroy();
		child.stdin.pipe(socket);
		socket.on("data", (chunk) => child.stdout.write(chunk));
		socket.once("error", (error) => child.fail(error, { code: 1 }));
		socket.once("close", () => child.finish(0));
		socket.once("end", () => child.finish(0));
	})();
	return child;
}
