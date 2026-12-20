/**
 * The main process's side of `ytimesyDesktop.chats` (phase 2): forwards the
 * page's reads to the runner worker, which owns the store, and waits for its
 * answer. A worker that is not there, or does not answer in time, is the same
 * as a store that is off: the page reads the server.
 */
import {
	type ChatsRequest,
	parseChatsRequest,
} from "./store-chats/chat-requests.ts";

export type ChatsWorker = {
	postMessage(message: unknown): void;
	on(event: "message", listener: (message: unknown) => void): unknown;
	off(event: "message", listener: (message: unknown) => void): unknown;
};

export const CHATS_ANSWER_TIMEOUT_MS = 10_000;

export type ChatsCall = (request: unknown) => Promise<unknown>;

/** Answers for a request the worker cannot take (no worker, no answer, a bad request). */
function miss(request: ChatsRequest | null) {
	if (request?.op === "queued") return [];
	if (request?.op === "search")
		return { hits: [], indexing: false, indexed: 0, total: 0 };
	if (request?.op === "list") return { available: false };
	if (request?.op === "blob" || request?.op === "rename") return null;
	if (
		request?.op === "remember" ||
		request?.op === "hide" ||
		request?.op === "stop"
	)
		return false;
	if (request?.op === "move-to-computer")
		return {
			ok: false,
			message: "Open ytimesy on this computer to move the chat here.",
		};
	if (request?.op === "projects") return { projects: [] };
	if (request?.op === "add-project") return null;
	if (request?.op === "remove-project" || request?.op === "set-project-y2")
		return false;
	if (request?.op === "super-agent")
		return { ok: false, message: "This computer's chats are not open." };
	if (request?.op === "send") return { started: false, reason: "off" };
	return { local: false, reason: "off" };
}

/** `local/<provider>/<model>` as a class name: the provider only, letters and digits. */
function stalledSendClass(modelId: string) {
	const provider = (modelId.split("/")[1] ?? "")
		.split(/[^A-Za-z0-9]+/)
		.filter(Boolean)
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join("")
		.slice(0, 20);
	return `${modelId.startsWith("local/") && provider ? provider : "Local"}SendStalledError`;
}

export function createChatsCall(
	getWorker: () => ChatsWorker | null,
	options: {
		readonly timeoutMs?: number;
		/**
		 * A send the worker did not answer in time (the page then sends the
		 * server's way): a class name for the diagnostics log, made of the
		 * route's provider only (`CodexSendStalledError`). No id, no text.
		 */
		readonly onSendStalled?: (errorClass: string) => void;
		/** Development only (dev-hooks.ts devHoldSends): a send is not handed to the worker. */
		readonly holdSend?: () => boolean;
		/** The store is in use here, so a missing runner is a restart, not "off". */
		readonly expectWorker?: () => boolean;
		/** How long a send waits for a restarting runner before it is refused. */
		readonly waitForWorkerMs?: number;
	} = {},
): ChatsCall {
	let next = 0;
	return async (value) => {
		const request = parseChatsRequest(value);
		let worker = getWorker();
		// A send made while the runner restarts after a crash waits for it: the
		// message is not lost to a gap of a second or two. Reads do not wait.
		if (
			request?.op === "send" &&
			!worker &&
			options.expectWorker?.() &&
			options.waitForWorkerMs
		) {
			for (
				const end = Date.now() + options.waitForWorkerMs;
				!worker && Date.now() < end;
			) {
				await new Promise((resolve) => setTimeout(resolve, 50));
				worker = getWorker();
			}
		}
		if (!request || !worker) return miss(request);
		const id = ++next;
		return new Promise((resolve) => {
			const done = (answer: unknown) => {
				clearTimeout(timer);
				worker.off("message", listener);
				resolve(answer);
			};
			const listener = (message: unknown) => {
				const reply = message as {
					type?: string;
					id?: number;
					answer?: unknown;
				};
				if (reply?.type === "chats-reply" && reply.id === id)
					done(reply.answer);
			};
			const timer = setTimeout(() => {
				if (request.op === "send") {
					try {
						options.onSendStalled?.(stalledSendClass(request.modelId));
					} catch {
						// Diagnostics are best effort.
					}
				}
				done(miss(request));
			}, options.timeoutMs ?? CHATS_ANSWER_TIMEOUT_MS);
			if (request.op === "send" && options.holdSend?.()) return;
			worker.on("message", listener);
			worker.postMessage({ type: "chats-request", id, request });
		});
	};
}
