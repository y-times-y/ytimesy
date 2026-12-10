import { ModelConnectionFailure } from "#/domain/model-connection-failure";

/** A request that never reached the provider and is worth one more quick try. */
const REPEATABLE = new Set([
	"ECONNREFUSED",
	"ENOTFOUND",
	"EAI_AGAIN",
	"ECONNRESET",
	"ENETUNREACH",
	"EHOSTUNREACH",
	"EPIPE",
]);
/** The connect attempt already waited its own timeout: more waiting helps nobody. */
const FINAL = new Set(["ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT"]);

/** Waits before the first and second repeat (ms): the whole failure shows in about 1.5 s. */
export const CONNECTION_REPEAT_DELAYS_MS = [400, 1_100] as const;

function networkCode(error: unknown): string | null {
	for (let depth = 0, current = error; depth < 6; depth++) {
		if (!(current instanceof Error)) return null;
		const { code } = current as { code?: unknown };
		if (typeof code === "string" && (REPEATABLE.has(code) || FINAL.has(code)))
			return code;
		current = current.cause;
	}
	return null;
}

/**
 * Model requests that fail before any answer (nothing listening, no DNS, a
 * reset socket) are repeated twice quickly and then end as a
 * ModelConnectionFailure. Without it the AI SDK's own backoff (2, 4, 8, 16 s)
 * and the step retries on top of it kept "Working" on screen for over a minute
 * before saying the provider could not be reached. HTTP answers (429, 5xx,
 * overloads) pass through untouched and keep the longer backoff.
 */
export function connectionFailFastFetch(
	upstream: typeof globalThis.fetch,
	options: { wait?: (ms: number) => Promise<unknown> } = {},
): typeof globalThis.fetch {
	const wait =
		options.wait ??
		((ms: number) => new Promise((done) => setTimeout(done, ms)));
	return async (input, init) => {
		for (let attempt = 0; ; attempt++) {
			try {
				return await upstream(input, init);
			} catch (error) {
				const code = init?.signal?.aborted ? null : networkCode(error);
				if (!code) throw error;
				const delay = CONNECTION_REPEAT_DELAYS_MS[attempt];
				if (delay === undefined || FINAL.has(code))
					throw new ModelConnectionFailure();
				await wait(delay);
				if (init?.signal?.aborted) throw error;
			}
		}
	};
}
