import { SendStoppedError } from "./sends-in-order";

/**
 * One message sent until the server has it. A connection that drops, or one
 * that died without a word (a phone changing networks), is not a failed send:
 * the message stays shown as "Sending…", the chat is asked whether it holds
 * it, and it goes again under the same id, which the server stores once. Only
 * the server's own refusal, Stop, or minutes without any connection give the
 * text back.
 */

/** A request with no answer this long: ask whether the message arrived. */
export const ATTEMPT_QUIET_MS = 10_000;
/** A request this old whose message the server does not hold is sent again. */
const REPEAT_AFTER_MS = 20_000;
/** The first wait after a lost request; doubled each time up to the cap. */
const RETRY_FIRST_MS = 1_000;
const RETRY_CAP_MS = 10_000;
/** Nothing got through for this long: the text goes back to the box. */
export const PERSISTENT_SEND_GIVE_UP_MS = 5 * 60_000;

/** Asking the server whether it has the message is cut off after this. */
const LANDED_WITHIN_MS = 10_000;

export const NO_CONNECTION = "No connection. Your message is back in the box.";

type Attempt<T> = {
	readonly startedAt: number;
	readonly abort: AbortController;
	outcome: { readonly value: T } | { readonly error: unknown } | null;
	/** Its request is known to be over without an answer. */
	lost: boolean;
};

export async function persistentSend<T>(input: {
	readonly attempt: (signal: AbortSignal) => Promise<T>;
	/** The answer read back when the server holds the message, else null; rejects when it cannot be asked. */
	readonly landed: () => Promise<T | null>;
	/** Whether an error means no answer came, and not that the server said no. */
	readonly lost: (error: unknown) => boolean;
	/**
	 * The server stores a message id once per chat. A new chat's first message
	 * has no chat yet: sent beside a request still on its way it could open two.
	 */
	readonly repeatable: boolean;
	/** The send waits for the connection (shown as "Sending…"). */
	readonly onWaiting: () => void;
	/** Stop: a message no request carries is given back; one on its way is not sent again. */
	readonly stopped: AbortSignal;
	/** Tells when the person is back; Infinity: what was connected is probably dead. */
	readonly watchReturn: (wake: (awayMs: number) => void) => () => void;
}): Promise<T> {
	const startedAt = Date.now();
	const attempts: Attempt<T>[] = [];
	let checks = 0;
	const delay = () =>
		Math.min(RETRY_CAP_MS, RETRY_FIRST_MS * 2 ** Math.max(0, checks - 1));
	let wake = () => {};
	let returned = false;
	/** When the network last changed: a request from before it is dead. */
	let networkAt = Number.NEGATIVE_INFINITY;
	const unwatch = input.watchReturn((awayMs) => {
		returned = true;
		if (awayMs === Number.POSITIVE_INFINITY) networkAt = Date.now();
		wake();
	});
	const onStop = () => wake();
	input.stopped.addEventListener("abort", onStop);

	const onItsWay = () => attempts.some((made) => !made.lost && !made.outcome);
	const settled = () => attempts.some((made) => !made.lost && made.outcome);
	const givenBack = () => input.stopped.aborted && !onItsWay();
	const start = () => {
		const made: Attempt<T> = {
			startedAt: Date.now(),
			abort: new AbortController(),
			outcome: null,
			lost: false,
		};
		attempts.push(made);
		const settle = (outcome: Attempt<T>["outcome"]) => {
			made.outcome = outcome;
			wake();
		};
		input.attempt(made.abort.signal).then(
			(value) => settle({ value }),
			(error: unknown) => settle({ error }),
		);
	};
	/** Until a request settles, the person is back, Stop, or `ms` passed. */
	const wait = (ms: number) =>
		new Promise<null>((resolve) => {
			const done = () => {
				clearTimeout(timer);
				// A later wait may be the one listening now.
				if (wake === done) wake = () => {};
				resolve(null);
			};
			const timer = setTimeout(done, ms);
			wake = done;
			if (returned || settled() || givenBack()) done();
		});

	try {
		start();
		for (;;) {
			await wait(checks === 0 ? ATTEMPT_QUIET_MS : delay());
			returned = false;
			for (const made of attempts) {
				if (made.lost || !made.outcome) continue;
				if ("value" in made.outcome) return made.outcome.value;
				if (!input.lost(made.outcome.error)) throw made.outcome.error;
				made.lost = true;
			}
			checks++;
			input.onWaiting();
			// An answer, Stop or the person's return is not held up by the asking.
			let asked = false;
			const held = await Promise.race([
				input.landed().then(
					(value) => {
						asked = true;
						return value;
					},
					() => null,
				),
				wait(LANDED_WITHIN_MS),
			]);
			if (held !== null) return held;
			if (settled()) continue;
			if (givenBack()) throw new SendStoppedError();
			const newest = attempts.at(-1) as Attempt<T>;
			const old = Date.now() - newest.startedAt >= REPEAT_AFTER_MS;
			// Only a try that began after the limit ends it (a laptop that slept
			// past it still gets one), or a request nothing may be sent beside.
			const end = startedAt + PERSISTENT_SEND_GIVE_UP_MS;
			if (
				(newest.startedAt >= end && (newest.lost || old)) ||
				(onItsWay() &&
					(!input.repeatable || input.stopped.aborted) &&
					Date.now() >= end)
			)
				throw new Error(NO_CONNECTION);
			if (input.stopped.aborted) continue;
			if (!input.repeatable && asked && old && newest.startedAt < networkAt) {
				// The network it left on is gone and the server never got it.
				newest.lost = true;
				newest.abort.abort();
			}
			if (input.repeatable ? !newest.lost && !old : onItsWay()) continue;
			// A failed request waits a little, unless the connection is back.
			if (newest.outcome) await wait(delay());
			if (givenBack()) throw new SendStoppedError();
			if (!settled()) start();
		}
	} finally {
		unwatch();
		input.stopped.removeEventListener("abort", onStop);
	}
}
