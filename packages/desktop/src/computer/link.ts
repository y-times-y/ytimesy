/**
 * The runner (a worker) to main process route for computer use: the worker's
 * tools ask, the main process's computer service answers. Two small halves over
 * any message channel, so tests wire them back to back. Same shape as the
 * built-in browser's link (browser/link.ts), plus where the turn was started.
 */
import type {
	ComputerAnswer,
	ComputerCall,
	LocalComputerLink,
	TurnOrigin,
} from "../../../../src/domain/local-computer.ts";
import type { ComputerService } from "./service.ts";

/** Worker to main. */
export type ComputerToMain =
	| {
			readonly type: "computer-call";
			readonly id: number;
			readonly chatId: string;
			readonly turnId: string;
			readonly call: ComputerCall;
	  }
	| {
			readonly type: "computer-turn";
			readonly state: "start" | "end";
			readonly chatId: string;
			readonly turnId: string;
			readonly origin?: TurnOrigin;
	  };

/** Main to worker. */
export type ComputerToWorker =
	| {
			readonly type: "computer-answer";
			readonly id: number;
			readonly answer: ComputerAnswer;
	  }
	| {
			/** The person's switch in Settings (said at start and on every change). */
			readonly type: "computer-enabled";
			readonly enabled: boolean;
			/** Computer use is part of this app (a Mac with the helper); said at start. */
			readonly available?: boolean;
	  };

/** Every message the worker must hear from main: the answers and the switch (the switch was once dropped, leaving the tools off for good). */
export function isComputerToWorker(
	message: unknown,
): message is ComputerToWorker {
	const type = (message as { type?: unknown } | null)?.type;
	return type === "computer-answer" || type === "computer-enabled";
}

/** The worker's half: a LocalComputerLink whose calls travel as messages. */
export function workerComputerLink(channel: {
	post(message: ComputerToMain): void;
	onAnswer(listener: (message: ComputerToWorker) => void): void;
	/** Longer than the main process's own call timeout. */
	timeoutMs?: number;
}): LocalComputerLink {
	let next = 1;
	const pending = new Map<
		number,
		{ resolve(value: unknown): void; reject(error: Error): void }
	>();
	// Off until the app says otherwise: a turn never gets tools the person has not turned on.
	let enabled = false;
	// Unknown until the app says: a turn is not told about a feature this app lacks.
	let available = false;
	channel.onAnswer((message) => {
		if (message.type === "computer-enabled") {
			enabled = message.enabled === true;
			if (message.available !== undefined) available = message.available;
			return;
		}
		const waiting = pending.get(message.id);
		if (!waiting) return;
		pending.delete(message.id);
		if (message.answer.ok) waiting.resolve(message.answer.result);
		else waiting.reject(new Error(message.answer.error));
	});
	return {
		enabled: () => enabled,
		available: () => available,
		turn(chatId, turnId, origin) {
			channel.post({
				type: "computer-turn",
				state: "start",
				chatId,
				turnId,
				origin,
			});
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
							reject(new Error("The computer took too long to answer."));
						}, channel.timeoutMs ?? 120_000);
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
						channel.post({ type: "computer-call", id, chatId, turnId, call });
					});
				},
				end() {
					if (ended) return;
					ended = true;
					for (const id of mine) {
						pending.get(id)?.reject(new Error("This turn is over."));
						pending.delete(id);
					}
					channel.post({ type: "computer-turn", state: "end", chatId, turnId });
				},
			};
		},
	};
}

const ORIGINS: readonly TurnOrigin[] = ["window", "remote", "y2"];

/** The main process's half: runs a worker's message against the service. */
export function handleWorkerComputerMessage(
	service: ComputerService,
	message: ComputerToMain,
	reply: (message: ComputerToWorker) => void,
) {
	const text = (value: unknown) =>
		typeof value === "string" && value.length > 0 && value.length < 200;
	if (!text(message.chatId) || !text(message.turnId)) {
		if (message.type === "computer-call")
			reply({
				type: "computer-answer",
				id: message.id,
				answer: { ok: false, error: "Unknown computer request." },
			});
		return;
	}
	if (message.type === "computer-turn") {
		if (message.state === "start") {
			// Anything but a known origin is treated as the strictest one.
			const origin: TurnOrigin = ORIGINS.includes(message.origin as TurnOrigin)
				? (message.origin as TurnOrigin)
				: "remote";
			service.beginTurn(message.chatId, message.turnId, origin);
		} else service.endTurn(message.chatId, message.turnId);
		return;
	}
	void service
		.call(message.chatId, message.turnId, message.call)
		.then((answer) =>
			reply({ type: "computer-answer", id: message.id, answer }),
		);
}

export function isComputerToMain(value: unknown): value is ComputerToMain {
	const type = (value as { type?: unknown } | null)?.type;
	return type === "computer-call" || type === "computer-turn";
}
