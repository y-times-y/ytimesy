const DROPPED = new Set(["host", "connection", "content-length", "keep-alive"]);

/**
 * Passes a request on to the edge Worker at the same path and query, with its
 * headers (the credential it carries) and body as they came: the Worker
 * authenticates it exactly as if the caller had sent it there. Bodies on
 * these routes are small and bounded (a delta, an MCP message), so the body is
 * read, not streamed.
 */
export async function forwardToEdge(
	send: typeof fetch,
	edgeUrl: string,
	request: Request,
) {
	const source = new URL(request.url);
	const headers = new Headers();
	for (const [name, value] of request.headers)
		if (!DROPPED.has(name)) headers.set(name, value);
	const hasBody = request.method !== "GET" && request.method !== "HEAD";
	return send(new URL(`${source.pathname}${source.search}`, edgeUrl), {
		method: request.method,
		headers,
		body: hasBody ? await request.arrayBuffer() : null,
		redirect: "manual",
	});
}
