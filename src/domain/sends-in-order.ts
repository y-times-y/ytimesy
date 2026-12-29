/**
 * One send of a chat at a time, in the order they were made. A message sent
 * before the one ahead of it is answered goes out after that answer, or its
 * failure: overtaking it would swap the two in the chat.
 */

/** A message still waiting its turn when the person pressed Stop: it was never sent. */
export class SendStoppedError extends Error {
	constructor() {
		super("Stopped before it was sent.");
	}
}

/** What a send can use while it is the one being sent. */
export type SendTurn = {
	/** The next one waits however long this takes (it is waiting for the connection, and settles). */
	readonly hold: () => void;
	/** Aborts when the person presses Stop. */
	readonly stopped: AbortSignal;
};

type Job = {
	run: (turn: SendTurn) => Promise<unknown>;
	stopped?: () => void;
};
type Line = {
	sending: symbol | null;
	/** Tells the send going out now about Stop. */
	stop: AbortController;
	waiting: Job[];
};

export function createSendsInOrder(options: {
	/** A send with no answer for this long no longer holds back the next one. */
	readonly maxWaitMs: number;
}) {
	const lines = new Map<string, Line>();

	function next(chatId: string, line: Line) {
		const job = line.waiting.shift();
		if (!job) {
			line.sending = null;
			lines.delete(chatId);
			return;
		}
		const turn = Symbol();
		line.sending = turn;
		line.stop = new AbortController();
		const done = () => {
			clearTimeout(timer);
			if (line.sending === turn) next(chatId, line);
		};
		const timer = setTimeout(done, options.maxWaitMs);
		job
			.run({
				hold: () => clearTimeout(timer),
				stopped: line.stop.signal,
			})
			.then(done, done);
	}

	function join(chatId: string, job: Job, first = false) {
		const line = lines.get(chatId) ?? {
			sending: null,
			stop: new AbortController(),
			waiting: [],
		};
		lines.set(chatId, line);
		if (first) line.waiting.unshift(job);
		else line.waiting.push(job);
		if (!line.sending) next(chatId, line);
	}

	return {
		send<T>(
			chatId: string | undefined,
			send: (turn: SendTurn) => Promise<T>,
		): Promise<T> {
			// A new chat's first message has nothing ahead of it.
			if (!chatId)
				return send({
					hold: () => {},
					stopped: new AbortController().signal,
				});
			return new Promise<T>((sent, failed) =>
				join(chatId, {
					run: async (turn) => {
						try {
							sent(await send(turn));
						} catch (error) {
							failed(error);
						}
					},
					stopped: () => failed(new SendStoppedError()),
				}),
			);
		},
		/**
		 * The person pressed Stop: messages still waiting are not sent. One already
		 * on its way may start its turn after that Stop, so `stopAgain` runs right
		 * behind it, before anything sent later.
		 */
		stop(chatId: string, stopAgain: () => Promise<unknown>) {
			const line = lines.get(chatId);
			if (!line?.sending) return;
			// Newest first: each goes back to the front of the message box.
			for (const job of line.waiting.splice(0).reverse()) job.stopped?.();
			line.stop.abort();
			join(chatId, { run: stopAgain }, true);
		},
	};
}
