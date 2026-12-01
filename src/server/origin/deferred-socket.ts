import type { WebSocket } from "ws";
import type { TurnBoxWorkerSocket } from "../edge/turn-box-socket";

type Listener = (event: { data: string | ArrayBuffer }) => void;

/** The server end of a box socket, handed to the box routes before the HTTP upgrade has happened. */
export class DeferredSocket implements TurnBoxWorkerSocket {
	private ws: WebSocket | null = null;
	private readonly outbox: string[] = [];
	private readonly listeners = {
		message: [] as Listener[],
		close: [] as (() => void)[],
		error: [] as (() => void)[],
	};
	private ended = false;
	private pendingClose: { code?: number; reason?: string } | null = null;

	accept() {}

	send(message: string) {
		if (this.ended) return;
		if (this.ws) this.ws.send(message);
		else this.outbox.push(message);
	}

	close(code?: number, reason?: string) {
		if (this.ws) this.ws.close(code, reason);
		else this.pendingClose = { code, reason };
	}

	addEventListener(type: "message", listener: Listener): void;
	addEventListener(type: "close" | "error", listener: () => void): void;
	addEventListener(
		type: "message" | "close" | "error",
		listener: Listener | (() => void),
	) {
		if (type === "message") this.listeners.message.push(listener as Listener);
		else this.listeners[type].push(listener as () => void);
	}

	/** The upgrade completed: frames flow both ways from here. */
	attach(ws: WebSocket) {
		this.ws = ws;
		ws.on("message", (data, isBinary) => {
			const bytes = Array.isArray(data) ? Buffer.concat(data) : data;
			const text = isBinary
				? (new Uint8Array(bytes as Buffer).buffer as ArrayBuffer)
				: (bytes as Buffer).toString("utf8");
			for (const listener of this.listeners.message) listener({ data: text });
		});
		ws.on("close", () => this.end("close"));
		ws.on("error", () => this.end("error"));
		if (this.pendingClose) {
			ws.close(this.pendingClose.code, this.pendingClose.reason);
			return;
		}
		for (const message of this.outbox.splice(0)) ws.send(message);
	}

	/** The upgrade never happened (the peer went away first): the socket's cleanup still runs. */
	abandon() {
		this.end("close");
	}

	private end(kind: "close" | "error") {
		if (this.ended) return;
		this.ended = true;
		for (const listener of this.listeners[kind]) listener();
		if (kind === "error")
			for (const listener of this.listeners.close) listener();
	}
}
