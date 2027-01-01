import { readBoundedRequestBody } from "./bounded-request-body";
import { DIRECT_MODEL_ENDPOINTS } from "./browse-models";
import {
	CUSTOM_ENDPOINT_PATHS,
	customEndpointProblem,
} from "./custom-model-endpoint";
import { MODEL_PROVIDERS, type ModelProvider } from "./model-connection";
import {
	presentedTurnBoxToken,
	type TurnBoxGrant,
	verifyTurnBoxGrant,
} from "./turn-box-grant";
import {
	MODEL_ENDPOINT_REFUSED,
	TURN_ACCESS_ENDED,
	TURN_BOX_PATHS,
} from "./turn-box-protocol";
import {
	SUBSCRIPTION_ERROR_HEADER,
	subscriptionRefusalOf,
} from "./turn-box-subscription";

/**
 * The edge's model proxy for turn runner boxes: API-KEY connections and, since
 * stage 3, the two subscription routes (Codex, Grok; see below). For an
 * API key:
 * The box sends the provider request (the SDK's own request, with a base URL
 * of `<edge>/box/v1/model` and the turn's grant as its API key); the edge
 * checks the grant's turn and lease, decrypts the turn's own connection,
 * and streams the request to the provider's OFFICIAL origin with the real
 * key, or for a "compatible" connection to the endpoint the person saved
 * (custom-model-endpoint.ts). The box never names the host, so it (or a
 * prompt-injected model) cannot aim the key at another one.
 * Bodies stream both ways; nothing here logs a key, a grant or a body.
 */
const MAX_REQUEST_BYTES = 32 * 1024 * 1024;
const MAX_PATH_LENGTH = 200;

/** The only upstream origins: each provider's official API, and the makers' own APIs a direct key uses (a person's own endpoint: ownEndpointCall). */
export const TURN_BOX_MODEL_ORIGINS: ReadonlySet<string> = new Set(
	[
		...Object.values(MODEL_PROVIDERS).map((provider) => provider.baseUrl),
		...Object.values(DIRECT_MODEL_ENDPOINTS),
	]
		.filter((url): url is string => Boolean(url))
		.map((url) => new URL(url).origin),
);

/** The only origin each subscription route may reach (the edge adds the OAuth bearer). */
export const SUBSCRIPTION_ORIGINS = {
	codex: "https://chatgpt.com",
	xai: "https://api.x.ai",
} as const;
/** A subscription request body is held (not streamed) so a 401 can be resent once after a refresh and egress can fail over. */
const MAX_SUBSCRIPTION_BODY_BYTES = 8 * 1024 * 1024;
/** Only these paths of the Codex backend are served (native compaction is not run through the subscription transport). */
const CODEX_PATHS = new Set(["/codex/responses"]);

/** Told which model just answered; set only while the connection has a refused model remembered. */
type ServedModel = (model: string) => Promise<unknown>;

/** The model a request names: in its body, or in the path of Google's API. */
function requestedModel(path: string, body: string): string | null {
	const named = /^\/models\/([^/:?]+):/.exec(path)?.[1];
	if (named) return decodeURIComponent(named);
	try {
		const { model } = JSON.parse(body) as { model?: unknown };
		return typeof model === "string" ? model : null;
	} catch {
		return null;
	}
}

/** Never fails the answer it follows. */
async function reportServed(
	served: ServedModel | undefined,
	response: Response,
	model: string | null,
) {
	if (served && model && response.ok)
		await served(model).catch(() => undefined);
}

export type TurnBoxModelAuthorization =
	/**
	 * A subscription route: the edge, which holds the OAuth tokens, sends the
	 * request itself through `send` (token read and rotation, one refresh and
	 * resend on 401, egress paths, response-header logging: the same code the
	 * Durable Object's transport runs). The box never sees a credential.
	 */
	| {
			readonly kind: "ok";
			readonly connectionKind: "subscription";
			readonly subscription: keyof typeof SUBSCRIPTION_ORIGINS;
			readonly baseUrl: string;
			readonly send: (url: string, init: RequestInit) => Promise<Response>;
			readonly served?: ServedModel;
	  }
	| {
			readonly kind: "ok";
			/** "key" is the only kind served; anything else is refused here too. */
			readonly connectionKind: string;
			readonly provider: ModelProvider;
			readonly baseUrl: string;
			readonly apiKey: string;
			/** One extra origin this grant may reach (load tests only: load-model-origin.ts). */
			readonly permittedOrigin?: string;
			readonly served?: ServedModel;
	  }
	/** The lease is gone, or the turn has no API-key connection. */
	| { readonly kind: "refused"; readonly status: 401 | 403 | 429 };

const FORWARDED_REQUEST_HEADERS = new Set([
	"accept",
	"anthropic-beta",
	"anthropic-version",
	"content-type",
	"openai-beta",
]);
/** Extra request headers a subscription route's SDK sets (cache affinity); never an authorization. */
const SUBSCRIPTION_REQUEST_HEADERS = new Set([
	"session-id",
	"x-grok-conv-id",
	"x-session-id",
]);
/** Rate-limit and usage headers of the plans pass through (x-codex-primary-used-percent and the like). */
const SUBSCRIPTION_RESPONSE_PREFIXES = [
	"x-codex-",
	"x-models-",
	"x-oai-",
	"openai-",
	"x-reasoning",
	"x-xai-",
	"ratelimit",
];
const FORWARDED_RESPONSE_HEADERS = new Set([
	"content-type",
	"request-id",
	"x-request-id",
	"retry-after",
	"x-should-retry",
]);
/** Query parameters the providers' streaming endpoints use; no credentials. */
const ALLOWED_QUERY = new Set(["alt"]);

/** The provider path after the proxy prefix, or null when it is not a plain API path. */
export function turnBoxModelPath(url: URL): string | null {
	const prefix = `${TURN_BOX_PATHS.model}/`;
	if (!url.pathname.startsWith(prefix)) return null;
	const rest = url.pathname.slice(prefix.length);
	if (!rest || rest.length > MAX_PATH_LENGTH) return null;
	const segments = rest.split("/");
	if (
		segments.some(
			(segment) =>
				!/^[A-Za-z0-9._:-]+$/.test(segment) ||
				segment === "." ||
				segment === "..",
		)
	)
		return null;
	for (const name of url.searchParams.keys())
		if (!ALLOWED_QUERY.has(name)) return null;
	return `/${rest}${url.search}`;
}

/** A model call to the endpoint this person saved, at an address we may call. */
const ownEndpointCall = (
	authorization: { readonly provider: ModelProvider; readonly baseUrl: string },
	path: string,
) =>
	authorization.provider === "compatible" &&
	CUSTOM_ENDPOINT_PATHS.has(path.split("?")[0] as string) &&
	customEndpointProblem(authorization.baseUrl) === null;

function authHeaders(provider: ModelProvider, apiKey: string) {
	if (provider === "anthropic") return { "x-api-key": apiKey };
	if (provider === "google") return { "x-goog-api-key": apiKey };
	return { authorization: `Bearer ${apiKey}` };
}

/** The key in the `x-api-key`/`x-goog-api-key` or bearer slot an SDK puts its "API key" in. */
function presentedGrant(headers: Headers) {
	return (
		presentedTurnBoxToken(headers) ??
		headers.get("x-api-key") ??
		headers.get("x-goog-api-key")
	);
}

function refusal(status: number, message: string) {
	return Response.json(
		{ error: { type: "permission_error", message } },
		{ status, headers: { "x-should-retry": "false" } },
	);
}

export async function proxyTurnBoxModel(
	request: Request,
	options: {
		/** The edge's public key (a box cannot forge a grant without the private one). */
		readonly publicKey: string;
		/** Re-checks the lease and returns the turn's connection and its real key. */
		readonly authorize: (
			grant: TurnBoxGrant,
		) => Promise<TurnBoxModelAuthorization>;
		/**
		 * Reserves the request's tokens against the user's daily safety budget
		 * (api-usage-budget.ts) from its declared size, so a step needs no
		 * separate reserve request. When given, a body with no Content-Length
		 * is refused (411); false refuses with 429.
		 */
		readonly reserve?: (grant: TurnBoxGrant, bytes: number) => Promise<boolean>;
		readonly upstream?: typeof fetch;
		readonly now?: number;
		readonly log?: (message: string, detail: Record<string, unknown>) => void;
	},
): Promise<Response> {
	const log =
		options.log ?? ((message, detail) => console.warn(message, detail));
	const drop = () => request.body?.cancel().catch(() => undefined);
	const url = new URL(request.url);
	const path = turnBoxModelPath(url);
	if (request.method !== "POST" || !path) {
		await drop();
		return new Response(null, { status: 404 });
	}
	const grant = await verifyTurnBoxGrant(
		options.publicKey,
		presentedGrant(request.headers),
		options.now,
	);
	if (!grant) {
		await drop();
		return refusal(401, TURN_ACCESS_ENDED);
	}
	const length = Number(request.headers.get("content-length") ?? "0");
	if (Number.isFinite(length) && length > MAX_REQUEST_BYTES) {
		await drop();
		return new Response(null, { status: 413 });
	}
	let authorization: TurnBoxModelAuthorization;
	try {
		authorization = await options.authorize(grant);
	} catch {
		log("Turn box model proxy authorization failed.", { stage: "authorize" });
		await drop();
		return new Response(null, { status: 503 });
	}
	if (authorization.kind !== "ok") {
		await drop();
		return refusal(authorization.status, TURN_ACCESS_ENDED);
	}
	if ("send" in authorization)
		return proxySubscription(request, {
			authorization,
			path,
			log,
			drop,
		});
	if (authorization.connectionKind !== "key") {
		log("Turn box model proxy refused a connection kind.", {
			kind: authorization.connectionKind,
		});
		await drop();
		return refusal(403, "Only API-key connections run on a turn box.");
	}
	let origin: string;
	try {
		const base = new URL(authorization.baseUrl);
		if (base.protocol !== "https:" || base.username || base.password)
			throw new Error("bad base URL");
		origin = base.origin;
	} catch {
		await drop();
		return refusal(403, MODEL_ENDPOINT_REFUSED);
	}
	if (
		!TURN_BOX_MODEL_ORIGINS.has(origin) &&
		authorization.permittedOrigin !== origin &&
		!ownEndpointCall(authorization, path)
	) {
		log("Turn box model proxy refused an origin.", {
			provider: authorization.provider,
		});
		await drop();
		return refusal(403, MODEL_ENDPOINT_REFUSED);
	}
	if (options.reserve) {
		if (!request.headers.has("content-length") || !(length > 0)) {
			await drop();
			return new Response(null, { status: 411 });
		}
		let reserved = false;
		try {
			reserved = await options.reserve(grant, length);
		} catch {
			log("Turn box model proxy reservation failed.", { stage: "reserve" });
		}
		if (!reserved) {
			await drop();
			return refusal(429, "The daily API usage safety budget is reached.");
		}
	}
	const headers = new Headers();
	for (const [name, value] of request.headers)
		if (FORWARDED_REQUEST_HEADERS.has(name.toLowerCase()))
			headers.set(name, value);
	for (const [name, value] of Object.entries(
		authHeaders(authorization.provider, authorization.apiKey),
	))
		headers.set(name, value);
	const target = `${authorization.baseUrl.replace(/\/+$/, "")}${path}`;
	const model = authorization.served
		? requestedModel(
				path,
				await request
					.clone()
					.text()
					.catch(() => ""),
			)
		: null;
	let response: Response;
	try {
		response = await (options.upstream ?? fetch)(target, {
			method: "POST",
			headers,
			body: request.body,
			redirect: "manual",
			signal: request.signal,
			duplex: "half",
		} as RequestInit);
	} catch {
		log("Turn box model proxy upstream failed.", { stage: "transport" });
		return new Response(null, { status: 502 });
	}
	if (response.status >= 300 && response.status < 400) {
		await response.body?.cancel().catch(() => undefined);
		log("Turn box model proxy refused an upstream redirect.", {});
		return new Response(null, { status: 502 });
	}
	if (response.status >= 400)
		await logUpstreamError(response, authorization, log);
	await reportServed(authorization.served, response, model);
	const forwarded = new Headers({ "cache-control": "no-store" });
	for (const [name, value] of response.headers) {
		const lower = name.toLowerCase();
		if (
			FORWARDED_RESPONSE_HEADERS.has(lower) ||
			lower.startsWith("anthropic-ratelimit-") ||
			lower.startsWith("x-ratelimit-")
		)
			forwarded.set(name, value);
	}
	return new Response(response.body, {
		status: response.status,
		headers: forwarded,
	});
}

async function proxySubscription(
	request: Request,
	input: {
		readonly authorization: Extract<
			TurnBoxModelAuthorization,
			{ send: unknown }
		>;
		readonly path: string;
		readonly log: (message: string, detail: Record<string, unknown>) => void;
		readonly drop: () => Promise<unknown> | undefined;
	},
): Promise<Response> {
	const { authorization, path, log } = input;
	const allowedOrigin = SUBSCRIPTION_ORIGINS[authorization.subscription];
	let base: URL;
	try {
		base = new URL(authorization.baseUrl);
	} catch {
		await input.drop();
		return refusal(403, MODEL_ENDPOINT_REFUSED);
	}
	if (
		base.origin !== allowedOrigin ||
		base.username ||
		base.password ||
		(authorization.subscription === "codex" &&
			!CODEX_PATHS.has(path.split("?")[0] as string))
	) {
		log("Turn box model proxy refused a subscription destination.", {
			subscription: authorization.subscription,
		});
		await input.drop();
		return refusal(403, MODEL_ENDPOINT_REFUSED);
	}
	let body: string;
	try {
		body = await readBoundedRequestBody(request, MAX_SUBSCRIPTION_BODY_BYTES);
	} catch {
		return new Response(null, { status: 413 });
	}
	const headers = new Headers();
	for (const [name, value] of request.headers) {
		const lower = name.toLowerCase();
		if (
			FORWARDED_REQUEST_HEADERS.has(lower) ||
			SUBSCRIPTION_REQUEST_HEADERS.has(lower)
		)
			headers.set(name, value);
	}
	const target =
		authorization.subscription === "codex"
			? `${base.origin}/backend-api${path}`
			: `${authorization.baseUrl.replace(/\/+$/, "")}${path}`;
	let response: Response;
	try {
		response = await authorization.send(target, {
			method: "POST",
			headers,
			body,
			redirect: "manual",
			signal: request.signal,
		});
	} catch (error) {
		const refused = subscriptionRefusalOf(error);
		if (refused) {
			log("Turn box model proxy: a subscription could not serve.", {
				subscription: authorization.subscription,
				code: refused.code,
			});
			return Response.json(
				{
					error: {
						type: "subscription_unavailable",
						...(refused.body as object),
					},
				},
				{
					status: refused.status,
					headers: {
						[SUBSCRIPTION_ERROR_HEADER]: refused.code,
						"cache-control": "no-store",
						"x-should-retry": "false",
					},
				},
			);
		}
		log("Turn box model proxy upstream failed.", { stage: "transport" });
		return new Response(null, { status: 502 });
	}
	if (response.status >= 300 && response.status < 400) {
		await response.body?.cancel().catch(() => undefined);
		log("Turn box model proxy refused an upstream redirect.", {});
		return new Response(null, { status: 502 });
	}
	const forwarded = new Headers({ "cache-control": "no-store" });
	for (const [name, value] of response.headers) {
		const lower = name.toLowerCase();
		if (
			FORWARDED_RESPONSE_HEADERS.has(lower) ||
			lower.startsWith("x-ratelimit-") ||
			SUBSCRIPTION_RESPONSE_PREFIXES.some((prefix) => lower.startsWith(prefix))
		)
			forwarded.set(name, value);
	}
	if (authorization.served)
		await reportServed(
			authorization.served,
			response,
			requestedModel(path, body),
		);
	// The stream is handed through untouched: no buffering, no transform.
	return new Response(response.body, {
		status: response.status,
		headers: forwarded,
	});
}

/**
 * An upstream 4xx or 5xx says what answered (status, server, ray id, a short
 * body head) so a refusal from a CDN is told apart from the provider's own
 * error. The body head never carries the key. The box still gets the full body.
 */
async function logUpstreamError(
	response: Response,
	authorization: { readonly provider: ModelProvider; readonly apiKey: string },
	log: (message: string, detail: Record<string, unknown>) => void,
) {
	let bodyHead = "";
	try {
		bodyHead = (await response.clone().text())
			.slice(0, 160)
			.split(authorization.apiKey)
			.join("[redacted]");
	} catch {
		// The body is optional detail.
	}
	log("Turn box model proxy upstream error.", {
		provider: authorization.provider,
		status: response.status,
		server: response.headers.get("server"),
		cfRay: response.headers.get("cf-ray"),
		bodyHead,
	});
}
