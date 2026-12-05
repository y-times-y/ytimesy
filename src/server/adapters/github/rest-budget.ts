/**
 * Counts this isolate's GitHub REST calls and the lowest `x-ratelimit-remaining`
 * it saw, and writes one counts-only line a minute (only when a call was made):
 * `{"event":"github.rest_budget","calls":n,"minRemaining":m,"resource":"core"}`.
 * An installation's hourly budget is shared by every user on it, so this lets an
 * operator (or a load-test guard) watch it fall before it reaches 0.
 *
 * No timer: the line is written by the call that finds the minute over, so an
 * idle isolate writes nothing. Tokens, ids and names never reach the line.
 */
const WINDOW_MS = 60_000;

type Headers = Record<string, string | number | undefined> | undefined;

/** Any Octokit (its typed hooks are narrower than this needs). */
type HookTarget = { readonly hook: unknown };
type RequestHooks = {
	after(name: "request", fn: (response: { headers?: Headers }) => void): void;
	error(
		name: "request",
		fn: (error: { response?: { headers?: Headers } }) => never,
	): void;
};

export function createRestBudget({
	now = Date.now,
	log = (line: string) => console.info(line),
}: {
	now?: () => number;
	log?: (line: string) => void;
} = {}) {
	let calls = 0;
	let minRemaining: number | null = null;
	let resource = "core";
	let windowStart = 0;
	const budget = {
		/** Writes the line for the calls counted so far, if any, and starts a new window. */
		flush() {
			if (calls > 0)
				log(
					JSON.stringify({
						event: "github.rest_budget",
						calls,
						minRemaining,
						resource,
					}),
				);
			calls = 0;
			minRemaining = null;
		},
		/** Counts one finished call from its response headers. */
		record(headers: Headers) {
			const at = now();
			if (calls === 0) windowStart = at;
			calls += 1;
			const remaining = Number(headers?.["x-ratelimit-remaining"]);
			if (
				headers?.["x-ratelimit-remaining"] !== undefined &&
				Number.isFinite(remaining) &&
				(minRemaining === null || remaining < minRemaining)
			)
				minRemaining = remaining;
			const kind = headers?.["x-ratelimit-resource"];
			if (typeof kind === "string" && /^[a-z_]{1,32}$/.test(kind))
				resource = kind;
			if (at - windowStart >= WINDOW_MS) budget.flush();
		},
		/** Counts every request this Octokit makes, answered or refused. */
		attach(octokit: HookTarget) {
			const { hook } = octokit as { hook?: RequestHooks };
			// Test doubles of Octokit have no hooks; the real one always does.
			if (!hook) return;
			hook.after("request", (response) => {
				budget.record(response.headers);
			});
			hook.error("request", (error) => {
				budget.record(error.response?.headers);
				throw error;
			});
		},
	};
	return budget;
}

/** This isolate's counter. */
export const githubRestBudget = createRestBudget();
