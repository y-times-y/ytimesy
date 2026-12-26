/**
 * The page renderer answers 500 ("Only HTML requests are supported here") to
 * an Accept header without text/html or *\/*. Feed readers, link previews and
 * fediverse servers send such headers for ordinary page addresses, so on
 * 2026-12-25 they got server errors for a post that worked in every browser.
 * They get the page (or the 404 page), as a site without the rule would send.
 */
export function acceptingPage(request: Request): Request {
	const accept = request.headers.get("accept");
	if (!accept || (request.method !== "GET" && request.method !== "HEAD"))
		return request;
	// The renderer's own test: a listed type that starts with one of the two.
	if (
		accept.split(",").some((type) => /^(?:text\/html|\*\/\*)/.test(type.trim()))
	)
		return request;
	// Routes that answer with data read Accept themselves.
	if (/^\/(?:api|_serverFn)\//.test(new URL(request.url).pathname))
		return request;
	const headers = new Headers(request.headers);
	headers.set("accept", `${accept}, text/html;q=0.1`);
	const page = new Request(request.url, {
		method: request.method,
		headers,
		signal: request.signal,
	});
	const { cf } = request as { cf?: unknown };
	if (cf !== undefined) Object.defineProperty(page, "cf", { value: cf });
	return page;
}
