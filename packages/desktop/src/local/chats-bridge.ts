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
/** A move may start the chat's cloud machine, look through it and fetch a branch. */
export const MOVE_ANSWER_TIMEOUT_MS = 10 * 60_000;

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
	if (request?.op === "usage") return { rows: [] };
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
	/** The request once; `stalled` is set when the worker took the send and never answered. */
	const once = (
		value: unknown,
		stalled: { value: boolean },
	): Promise<unknown> | unknown => {
		const request = parseChatsRequest(value);
		const worker = getWorker();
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
			const timer = setTimeout(
				() => {
					if (request.op === "send") {
						stalled.value = true;
						try {
							options.onSendStalled?.(stalledSendClass(request.modelId));
						} catch {
							// Diagnostics are best effort.
						}
					}
					done(miss(request));
				},
				request.op === "move-to-computer"
					? MOVE_ANSWER_TIMEOUT_MS
					: (options.timeoutMs ?? CHATS_ANSWER_TIMEOUT_MS),
			);
			if (request.op === "send" && options.holdSend?.()) return;
			worker.on("message", listener);
			worker.postMessage({ type: "chats-request", id, request });
		});
	};
	return async (value) => {
		const request = parseChatsRequest(value);
		const end = Date.now() + (options.waitForWorkerMs ?? 0);
		for (;;) {
			const stalled = { value: false };
			const answer = await once(value, stalled);
			// A send made while the runner restarts after a crash waits for it: the
			// runner is missing for a moment, then answers "off" until it is ready.
			// Never after a send the worker took and did not answer (it may have
			// started), and never for a runner the app has given up on. Reads do not wait.
			const notReady =
				request?.op === "send" &&
				!stalled.value &&
				(answer as { started?: unknown; reason?: unknown } | null)?.started ===
					false &&
				(answer as { reason?: unknown }).reason === "off";
			if (!notReady || Date.now() >= end || !options.expectWorker?.())
				return answer;
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
	};
}
