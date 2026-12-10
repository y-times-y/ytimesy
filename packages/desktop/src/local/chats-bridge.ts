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
	if (request?.op === "send") return { started: false, reason: "off" };
	return { local: false, reason: "off" };
}

export function createChatsCall(
	getWorker: () => ChatsWorker | null,
	options: { readonly timeoutMs?: number } = {},
): ChatsCall {
	let next = 0;
	return (value) => {
		const request = parseChatsRequest(value);
		const worker = getWorker();
		if (!request || !worker) return Promise.resolve(miss(request));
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
			const timer = setTimeout(
				() => done(miss(request)),
				options.timeoutMs ?? CHATS_ANSWER_TIMEOUT_MS,
			);
			worker.on("message", listener);
			worker.postMessage({ type: "chats-request", id, request });
		});
	};
}
