/**
 * What a failed model request says about itself, for the log. Provider errors
 * can echo credentials, so this keeps only the host and path (never the
 * query), the status, the server and ray id headers, and a body head with long
 * token-like strings removed. Anything that is not an HTTP response gives {}.
 */
export type HttpErrorDetail = {
	host?: string;
	path?: string;
	status?: number;
	server?: string;
	cfRay?: string;
	bodyHead?: string;
};

const BODY_HEAD_CHARACTERS = 160;
const TOKEN_LIKE = /[A-Za-z0-9_\-.]{24,}/g;

export function httpErrorDetail(error: unknown): HttpErrorDetail {
	if (!error || typeof error !== "object") return {};
	const { url, statusCode, responseHeaders, responseBody } = error as Record<
		string,
		unknown
	>;
	const detail: HttpErrorDetail = {};
	if (typeof statusCode === "number") detail.status = statusCode;
	if (typeof url === "string") {
		try {
			const parsed = new URL(url);
			detail.host = parsed.host;
			detail.path = parsed.pathname;
		} catch {
			// Not a URL; leave it out.
		}
	}
	if (responseHeaders && typeof responseHeaders === "object") {
		const headers = responseHeaders as Record<string, unknown>;
		if (typeof headers.server === "string") detail.server = headers.server;
		if (typeof headers["cf-ray"] === "string") detail.cfRay = headers["cf-ray"];
	}
	if (typeof responseBody === "string" && responseBody)
		detail.bodyHead = responseBody
			.replace(TOKEN_LIKE, "[token]")
			.slice(0, BODY_HEAD_CHARACTERS);
	return detail;
}
