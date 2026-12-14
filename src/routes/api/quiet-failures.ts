import { createFileRoute } from "@tanstack/react-router";
import {
	parseQuietFailureEvent,
	type QuietFailureEvent,
} from "../../domain/quiet-failure";
import {
	recordQuietFailures,
	summarizeDesktopReleases,
	summarizeQuietFailures,
} from "../../server/adapters/quiet-failures";
import { readSession } from "../../server/auth/auth";
import { requireSameOrigin } from "../../server/http";

/**
 * Quiet failures (docs/quiet-failures.md).
 *
 * POST: a signed-in person's page reports up to 5 events (the shared schema,
 * strict: an unknown field is a 400). Stored for three days, at most 30 an
 * hour per person. A store that fails is logged and answered 204: reporting
 * never fails the person.
 *
 * GET ?hours=24: the summary for the daily issue (scripts/quiet-failures-summary.ts);
 * GET ?view=releases&hours=72: the desktop's errors per active user by version
 * (the daily issue and the release gate, scripts/desktop-release-gate.ts). Both
 * with `Authorization: Bearer <token>` whose SHA-256 is
 * QUIET_FAILURES_SUMMARY_TOKEN_SHA256. Without that setting, or with another
 * token, it answers 404 like a route that does not exist.
 */
const MAX_BODY = 4_096;
const MAX_EVENTS = 5;

async function sha256Hex(text: string) {
	const digest = new Uint8Array(
		await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
	);
	return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join(
		"",
	);
}

/** Compares two hex digests in constant time for their length. */
function sameDigest(a: string, b: string) {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let index = 0; index < a.length; index++)
		diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
	return diff === 0;
}

function parseEvents(text: string): QuietFailureEvent[] | null {
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		return null;
	}
	const raw = (body as { events?: unknown } | null)?.events;
	if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_EVENTS)
		return null;
	const events = raw.map(parseQuietFailureEvent);
	return events.every((event) => event !== null)
		? (events as QuietFailureEvent[])
		: null;
}

export const Route = createFileRoute("/api/quiet-failures")({
	server: {
		handlers: {
			POST: async ({ request }) => {
				try {
					requireSameOrigin(request);
				} catch (refusal) {
					if (refusal instanceof Response) return refusal;
					throw refusal;
				}
				const text = await request.text().catch(() => "");
				if (text.length > MAX_BODY) return new Response(null, { status: 413 });
				const events = parseEvents(text);
				if (!events) return new Response(null, { status: 400 });
				const session = await readSession(request.headers).catch(() => null);
				if (!session) return new Response(null, { status: 401 });
				try {
					const stored = await recordQuietFailures(session.user.id, events);
					if (stored === "limited") return new Response(null, { status: 429 });
				} catch (error) {
					console.warn("quiet-failures.store-failed", {
						error: error instanceof Error ? error.name : "unknown",
					});
				}
				return new Response(null, { status: 204 });
			},
			GET: async ({ request }) => {
				const expected = process.env.QUIET_FAILURES_SUMMARY_TOKEN_SHA256;
				const token = request.headers
					.get("authorization")
					?.replace(/^Bearer\s+/i, "");
				if (
					!expected ||
					!token ||
					!sameDigest(await sha256Hex(token), expected.toLowerCase())
				)
					return new Response(null, { status: 404 });
				const asked = Number(new URL(request.url).searchParams.get("hours"));
				const hours =
					Number.isInteger(asked) && asked > 0 && asked <= 72 ? asked : 24;
				if (new URL(request.url).searchParams.get("view") === "releases")
					return Response.json(
						{ hours, releases: await summarizeDesktopReleases(hours) },
						{ headers: { "cache-control": "no-store" } },
					);
				return Response.json(
					{ hours, rows: await summarizeQuietFailures(hours) },
					{ headers: { "cache-control": "no-store" } },
				);
			},
		},
	},
});
