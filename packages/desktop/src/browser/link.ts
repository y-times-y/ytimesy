/**
 * The runner (a worker) to main process route for the built-in browser: the
 * worker's tools ask, the main process's browser service answers. Two small
 * halves over any message channel, so tests wire them back to back.
 */
import type {
	BrowserAnswer,
	BrowserCall,
	LocalBrowserLink,
} from "../../../../src/domain/local-browser.ts";
import type { BrowserService } from "./service.ts";

/** Worker to main. */
export type BrowserToMain =
	| {
			readonly type: "browser-call";
			readonly id: number;
			readonly chatId: string;
			readonly turnId: string;
			readonly call: BrowserCall;
	  }
	| {
			readonly type: "browser-turn";
			readonly state: "start" | "end";
			readonly chatId: string;
			readonly turnId: string;
	  };

/** Main to worker. */
export type BrowserToWorker = {
	readonly type: "browser-answer";
	readonly id: number;
	readonly answer: BrowserAnswer;
};

/** The worker's half: a LocalBrowserLink whose calls travel as messages. */
export function workerBrowserLink(channel: {
	post(message: BrowserToMain): void;
	onAnswer(listener: (message: BrowserToWorker) => void): void;
	/** Longer than the main process's own call timeout. */
	timeoutMs?: number;
}): LocalBrowserLink {
	let next = 1;
	const pending = new Map<
		number,
		{ resolve(value: unknown): void; reject(error: Error): void }
	>();
	channel.onAnswer((message) => {
		const waiting = pending.get(message.id);
		if (!waiting) return;
		pending.delete(message.id);
		if (message.answer.ok) waiting.resolve(message.answer.result);
		else waiting.reject(new Error(message.answer.error));
	});
	return {
		turn(chatId, turnId) {
			channel.post({ type: "browser-turn", state: "start", chatId, turnId });
			const mine = new Set<number>();
			let ended = false;
			return {
				call(call, signal) {
					if (ended) return Promise.reject(new Error("This turn is over."));
					signal?.throwIfAborted();
					const id = next++;
					mine.add(id);
					return new Promise<unknown>((resolve, reject) => {
						const timer = setTimeout(() => {
							pending.delete(id);
							reject(new Error("The browser took too long to answer."));
						}, channel.timeoutMs ?? 45_000);
						timer.unref?.();
						const done = () => {
							clearTimeout(timer);
							mine.delete(id);
						};
						pending.set(id, {
							resolve: (value) => {
								done();
								resolve(value);
							},
							reject: (error) => {
								done();
								reject(error);
							},
						});
						signal?.addEventListener(
							"abort",
							() => {
								pending.delete(id);
								done();
								reject(new Error("The call was cancelled."));
							},
							{ once: true },
						);
						channel.post({
							type: "browser-call",
							id,
							chatId,
							turnId,
							call,
						});
					});
				},
				end() {
					if (ended) return;
					ended = true;
					for (const id of mine) {
						pending.get(id)?.reject(new Error("This turn is over."));
						pending.delete(id);
					}
					channel.post({ type: "browser-turn", state: "end", chatId, turnId });
				},
			};
		},
	};
}

/** The main process's half: runs a worker's message against the service. */
export function handleWorkerBrowserMessage(
	service: BrowserService,
	message: BrowserToMain,
	reply: (message: BrowserToWorker) => void,
) {
	const text = (value: unknown) =>
		typeof value === "string" && value.length > 0 && value.length < 200;
	if (!text(message.chatId) || !text(message.turnId)) {
		if (message.type === "browser-call")
			reply({
				type: "browser-answer",
				id: message.id,
				answer: { ok: false, error: "Unknown browser request." },
			});
		return;
	}
	if (message.type === "browser-turn") {
		if (message.state === "start")
			service.beginTurn(message.chatId, message.turnId);
		else service.endTurn(message.chatId, message.turnId);
		return;
	}
	void service
		.call(message.chatId, message.turnId, message.call)
		.then((answer) =>
			reply({ type: "browser-answer", id: message.id, answer }),
		);
}

export function isBrowserToMain(value: unknown): value is BrowserToMain {
	const type = (value as { type?: unknown } | null)?.type;
	return type === "browser-call" || type === "browser-turn";
}
