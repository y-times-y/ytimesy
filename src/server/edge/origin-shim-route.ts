import type { z } from "zod";
import { readBoundedRequestBody } from "../../domain/bounded-request-body";
import {
	isOriginShimMethod,
	ORIGIN_SHIM_METHODS,
	ORIGIN_SHIM_PREFIX,
	type OriginShimMethod,
	SHIM_MAX_BODY_BYTES,
	verifyOriginShimCall,
} from "../../domain/origin-shim";
import type { TurnBoxReplayGuard } from "../../domain/turn-box-grant";

export const isOriginShimPath = (path: string) =>
	path.startsWith(ORIGIN_SHIM_PREFIX);

type Input<M extends OriginShimMethod> = z.infer<
	(typeof ORIGIN_SHIM_METHODS)[M]["input"]
>;

/** What each allowed call does in the Worker (the same Durable Object methods the box routes called in process). */
export type OriginShimHandlers = {
	[M in OriginShimMethod]: (input: Input<M>) => Promise<unknown>;
};

/**
 * The Worker side of the origin's signed calls (src/domain/origin-shim.ts):
 * 404 unless the secret is set, 405 for anything but POST, 404 for a method
 * that is not listed, 401 for a bad signature, stale timestamp or repeated
 * nonce, 400 for a body that does not match the method.
 */
export async function routeOriginShim(
	request: Request,
	deps: {
		readonly secret: string | undefined;
		readonly replay: TurnBoxReplayGuard;
		readonly handlers: OriginShimHandlers;
		readonly now?: () => number;
	},
): Promise<Response> {
	if (!deps.secret || deps.secret.length < 32)
		return new Response(null, { status: 404 });
	const name = new URL(request.url).pathname.slice(ORIGIN_SHIM_PREFIX.length);
	if (!isOriginShimMethod(name)) return new Response(null, { status: 404 });
	if (request.method !== "POST") return new Response(null, { status: 405 });
	let body: string;
	try {
		body = await readBoundedRequestBody(request, SHIM_MAX_BODY_BYTES);
	} catch {
		return new Response(null, { status: 413 });
	}
	const now = deps.now ?? Date.now;
	const accepted = await verifyOriginShimCall(
		deps.secret,
		name,
		request.headers,
		body,
		now(),
	);
	if (
		!accepted ||
		!deps.replay.consume(`shim:${accepted.nonce}`, accepted.expiresAt, now())
	)
		return new Response(null, { status: 401 });
	let parsed: unknown;
	try {
		parsed = ORIGIN_SHIM_METHODS[name].input.parse(
			body ? JSON.parse(body) : {},
		);
	} catch {
		return new Response(null, { status: 400 });
	}
	try {
		const handler = deps.handlers[name] as (input: unknown) => Promise<unknown>;
		const result = await handler(parsed);
		return Response.json(
			{ result: result ?? null },
			{ headers: { "cache-control": "no-store" } },
		);
	} catch (error) {
		console.warn("An origin shim call failed.", {
			method: name,
			name: error instanceof Error ? error.name : typeof error,
		});
		return new Response(null, { status: 503 });
	}
}
