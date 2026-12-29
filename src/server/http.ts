import { z } from "zod";
import { isDatabaseBusy } from "../domain/database-connection-failure";
import { captureServerException } from "./adapters/analytics";
import { authTrustedOrigins } from "./auth/providers";
import { serverConfig } from "./config";
export function requireSameOrigin(request: Request) {
	const origin = request.headers.get("origin");
	if (!origin || !authTrustedOrigins(serverConfig().APP_URL).includes(origin))
		throw new Response("Request origin is not allowed.", { status: 403 });
	if (!request.headers.get("content-type")?.startsWith("application/json"))
		throw new Response("JSON required.", { status: 415 });
}
/** A weak ETag of a JSON text: a native digest, not a JS loop over the string. */
async function etagOf(text: string) {
	const digest = new Uint8Array(
		await crypto.subtle.digest("SHA-1", new TextEncoder().encode(text)),
	);
	let hex = "";
	for (let index = 0; index < 10; index++)
		hex += digest[index].toString(16).padStart(2, "0");
	return `W/"${hex}"`;
}

/**
 * Runs an endpoint and answers JSON. With `revalidate` (the GET request) the
 * answer carries an ETag and an unchanged one goes back as a bodiless 304
 * (`private, no-cache`: the browser always asks, and keeps the body).
 */
export async function endpoint(
	operation: () => Promise<unknown>,
	revalidate?: Request,
): Promise<Response> {
	try {
		const answer = await operation();
		if (!revalidate)
			return Response.json(answer, {
				headers: { "Cache-Control": "no-store" },
			});
		const text = JSON.stringify(answer);
		const etag = await etagOf(text);
		const headers = { "Cache-Control": "private, no-cache", ETag: etag };
		if (revalidate.headers.get("if-none-match") === etag)
			return new Response(null, { status: 304, headers });
		return new Response(text, {
			headers: { ...headers, "Content-Type": "application/json" },
		});
	} catch (error) {
		if (error instanceof Response) return error;
		if (error instanceof z.ZodError)
			return Response.json({ error: "Invalid request." }, { status: 400 });
		const status =
			typeof error === "object" && error !== null && "status" in error
				? error.status
				: null;
		if (status === 401 || status === 403)
			return Response.json(
				{ error: "GitHub access expired or was denied. Reconnect GitHub." },
				{ status: 409 },
			);
		// The database being busy is not a GitHub problem: say so, and do not
		// send the user to reconnect GitHub (2026-11-29: pool timeouts showed
		// "reconnect GitHub" on every GitHub call).
		if (isDatabaseBusy(error))
			return Response.json(
				{ error: "The database is busy. Try again in a moment." },
				{ status: 503, headers: { "Retry-After": "5" } },
			);
		// A number or name GitHub doesn't have (or this account can't see) is an
		// answer, not a failure: reconnecting would change nothing.
		if (status === 404)
			return Response.json(
				{ error: "GitHub doesn't have this, or your account can't see it." },
				{ status: 404 },
			);
		// Provider exceptions can contain credentials in request headers; never
		// log them. Error tracking gets a redacted copy.
		void captureServerException(error, { source: "api" });
		return Response.json(
			{
				error:
					"The request could not be completed. Please retry or reconnect GitHub.",
			},
			{ status: 502 },
		);
	}
}
