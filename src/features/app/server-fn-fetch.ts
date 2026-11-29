import { BUILD_ID, BUILD_ID_HEADER } from "#/lib/build-id";
import { HttpRequestError } from "../projects/api";
import { markNewBuildAvailable } from "./new-build-reload";

/**
 * The fetch every server function call in the browser uses (src/start.ts).
 *
 * A server function that throws a Response (requireUser's 401 "Sign in
 * required", a 429 rate limit) answers it raw (`x-tss-raw: true`), and
 * TanStack Start's client then hands that Response back as the call's
 * *result* without looking at its status. So a signed-out tab "succeeded"
 * with a Response object, and the first code that read a field of it
 * crashed (the usage banner's `windows.filter`, after a session ended).
 * A raw answer that is not ok becomes a thrown error here instead, with the
 * server's text and status, as `requestJson` does for the plain API routes.
 */
export async function serverFnFetch(
	input: RequestInfo | URL,
	init?: RequestInit,
	fetchImpl: typeof fetch = fetch,
	options: {
		readonly build?: string;
		readonly onNewBuild?: () => void;
		readonly wait?: (ms: number) => Promise<void>;
	} = {},
): Promise<Response> {
	const response = await readOnce(input, init, fetchImpl, options.wait);
	// The server names its build on every answer: a tab on an older one gets
	// the calm "update available" notice instead of failing later on code or
	// server function ids the new deploy no longer has.
	const build = options.build ?? BUILD_ID;
	const server = response.headers.get(BUILD_ID_HEADER);
	if (build !== "development" && server && server !== build)
		(options.onNewBuild ?? markNewBuildAvailable)();
	if (response.ok || response.headers.get("x-tss-raw") !== "true")
		return response;
	const text = (await response.text().catch(() => "")).trim();
	throw new HttpRequestError(
		text && text.length <= 200 ? text : "Request failed.",
		response.status,
	);
}

/**
 * One automatic retry of a read (GET) after a network failure or a 503, after
 * a short pause. Never a write (it may have run) and never more than once.
 */
async function readOnce(
	input: RequestInfo | URL,
	init: RequestInit | undefined,
	fetchImpl: typeof fetch,
	wait: (ms: number) => Promise<void> = (ms) =>
		new Promise((resolve) => setTimeout(resolve, ms)),
) {
	const isRead = (init?.method ?? "GET").toUpperCase() === "GET";
	try {
		const response = await fetchImpl(input, init);
		if (!isRead || response.status !== 503) return response;
	} catch (error) {
		if (!isRead) throw error;
	}
	await wait(400);
	return fetchImpl(input, init);
}
