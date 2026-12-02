/**
 * What the edge handler's catch-all may log about an error that carries no
 * database code: its class and a short message with URLs and long tokens
 * removed. Error-class messages here do not carry credentials (those come with
 * a pg `code` and are reduced to it); this exists so "unclassified" stops
 * hiding why a route answered 503 (2026-12-02: /jobs/start for setup builds).
 */
export function failureDetail(error: unknown) {
	const name =
		error && typeof error === "object" && "name" in error
			? String((error as { name: unknown }).name).slice(0, 40)
			: typeof error;
	const raw =
		error instanceof Error
			? error.message
			: typeof error === "string"
				? error
				: "";
	const message = raw
		.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[url]")
		.replace(/[A-Za-z0-9_\-+/=]{32,}/g, "[token]")
		.replace(/\s+/g, " ")
		.slice(0, 160);
	return { name, message };
}
