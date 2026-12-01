import { connect as connectTcp } from "node:net";
import { Readable, Writable } from "node:stream";

/**
 * Node stand-in for the `cloudflare:sockets` module: the Node build maps that
 * specifier here (see nodeTarget in vite.config.ts), so code written against
 * the Workers socket (the Codex TCP tunnel) runs unchanged. Plain TCP only;
 * the callers do their own TLS above it (`secureTransport` is always "off").
 */
export function connect(
	address: { hostname: string; port: number },
	_options?: { secureTransport?: string; allowHalfOpen?: boolean },
) {
	const hostname = address.hostname.replace(/^\[|\]$/g, "");
	const socket = connectTcp({ host: hostname, port: address.port });
	const opened = new Promise<{ remoteAddress: string }>((resolve, reject) => {
		socket.once("connect", () => resolve({ remoteAddress: hostname }));
		socket.once("error", reject);
	});
	// A failed connect is reported through `opened`; do not also crash the process.
	opened.catch(() => undefined);
	const closed = new Promise<void>((resolve) => {
		socket.once("close", () => resolve());
	});
	return {
		readable: Readable.toWeb(socket) as unknown as ReadableStream<Uint8Array>,
		writable: Writable.toWeb(socket) as unknown as WritableStream<Uint8Array>,
		opened,
		closed,
		close: async () => {
			socket.destroy();
			await closed;
		},
	};
}
