/**
 * GitHub reads that revalidate instead of refetch. A GET keeps the answer and
 * its ETag per token and URL; the next one sends If-None-Match, and GitHub's
 * 304 costs no rate limit and almost no CPU (no body to receive). The 304 is
 * turned back into the 200 the caller expects, from the kept body, so callers
 * never see the difference and a changed answer always arrives fresh.
 *
 * Kept per isolate, bounded in entries and bytes. The token is part of the
 * key, so one user's answer is never served for another's request.
 */
const MAX_ENTRIES = 300;
const MAX_BODY_BYTES = 512 * 1024;
const MAX_TOTAL_BYTES = 8 * 1024 * 1024;

type Kept = {
	readonly etag: string;
	readonly body: string;
	readonly headers: readonly (readonly [string, string])[];
};

export type ConditionalFetchStats = {
	revalidated: number;
	notModified: number;
	stored: number;
};

export function conditionalFetch(transport: typeof fetch) {
	const kept = new Map<string, Kept>();
	let bytes = 0;
	const stats: ConditionalFetchStats = {
		revalidated: 0,
		notModified: 0,
		stored: 0,
	};
	const forget = (key: string) => {
		const old = kept.get(key);
		if (!old) return;
		bytes -= old.body.length;
		kept.delete(key);
	};
	const remember = (key: string, entry: Kept) => {
		forget(key);
		while (
			kept.size >= MAX_ENTRIES ||
			(bytes + entry.body.length > MAX_TOTAL_BYTES && kept.size > 0)
		) {
			const oldest = kept.keys().next().value;
			if (oldest === undefined) break;
			forget(oldest);
		}
		kept.set(key, entry);
		bytes += entry.body.length;
		stats.stored += 1;
	};
	/**
	 * A Response made here has an empty `url`, and Octokit's pagination builds
	 * the next page from `new URL(response.url)`: every paginated read failed
	 * with "Invalid URL" from 2026-11-30 (#118). Carry the request's URL over.
	 */
	const withUrl = (response: Response, url: string) =>
		Object.defineProperty(response, "url", { value: url });
	const replay = (entry: Kept, url: string) =>
		withUrl(
			new Response(entry.body, {
				status: 200,
				headers: new Headers(
					entry.headers.map(
						([name, value]) => [name, value] as [string, string],
					),
				),
			}),
			url,
		);
	const wrapped = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input as RequestInfo, init);
		const authorization = request.headers.get("authorization");
		if (
			request.method !== "GET" ||
			!authorization ||
			request.headers.has("if-none-match")
		)
			return transport(input as RequestInfo, init);
		const key = `${authorization}|${request.url}`;
		const known = kept.get(key);
		if (known) {
			request.headers.set("if-none-match", known.etag);
			stats.revalidated += 1;
		}
		const response = await transport(request);
		if (response.status === 304 && known) {
			stats.notModified += 1;
			// Most recently used last, so the oldest is dropped first.
			kept.delete(key);
			kept.set(key, known);
			return replay(known, request.url);
		}
		const etag = response.headers.get("etag");
		if (response.status === 200 && etag) {
			const body = await response.text();
			if (body.length <= MAX_BODY_BYTES)
				remember(key, {
					etag,
					body,
					headers: [...response.headers.entries()].filter(
						([name]) =>
							name !== "content-length" && name !== "content-encoding",
					),
				});
			return withUrl(
				new Response(body, {
					status: response.status,
					statusText: response.statusText,
					headers: response.headers,
				}),
				request.url,
			);
		}
		if (known) forget(key);
		return response;
	}) as typeof fetch;
	return Object.assign(wrapped, { stats });
}
