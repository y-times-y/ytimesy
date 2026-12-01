import {
	ORIGIN_NONCE_HEADER,
	ORIGIN_SIGNATURE_HEADER,
	ORIGIN_TIMESTAMP_HEADER,
	signOriginCall,
} from "./origin-signature";

/**
 * Client of the edge Worker's Durable Object shim. Node cannot reach a Durable
 * Object, so every call is one signed HTTP request:
 *
 *   POST {baseUrl}/do/v1/<class>/<id>/<method>
 *   content-type: application/json
 *   x-ytimesy-origin-timestamp / -nonce / -signature (origin-signature.ts)
 *   body: the method's argument as JSON (`{}` when none)
 *
 * 200 answers with the method's result as JSON (`null` for none). Any other
 * status answers `{ "error": "<message>", "code"?: "<code>" }`. Classes the
 * origin uses: ModelConversation (chat), UserHub, YSquaredCrew,
 * ProjectEnvironment, plus the pseudo classes `cron` (id `minute`, method
 * `tick`: the edge's every-minute work) and `artifacts` (id = repo name; the
 * memory repo handle's methods). `<id>` is a Durable Object name, URL-encoded.
 */
export type OriginShimCall = {
	class: string;
	id: string;
	method: string;
	body?: unknown;
	signal?: AbortSignal;
};

export class OriginShimError extends Error {
	constructor(
		readonly status: number,
		message: string,
		readonly code?: string,
	) {
		super(message);
		this.name = "OriginShimError";
	}
}

export type OriginShimClient = {
	call<T = unknown>(call: OriginShimCall): Promise<T>;
};

export type OriginShimOptions = {
	baseUrl: string;
	secret: string;
	timeoutMs?: number;
	fetch?: typeof fetch;
	now?: () => number;
	nonce?: () => string;
};

const NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

export function createOriginShimClient(
	options: OriginShimOptions,
): OriginShimClient {
	const base = new URL(options.baseUrl);
	if (options.secret.length < 32)
		throw new Error(
			"The origin signing secret must be at least 32 characters.",
		);
	const send = options.fetch ?? fetch;
	const now = options.now ?? Date.now;
	const nonce = options.nonce ?? (() => crypto.randomUUID());
	return {
		async call<T>(call: OriginShimCall) {
			for (const part of [call.class, call.method])
				if (!NAME.test(part))
					throw new Error(`Invalid Durable Object call part: ${part}`);
			if (!call.id || call.id.length > 500)
				throw new Error("Invalid Durable Object id.");
			const path = `/do/v1/${call.class}/${encodeURIComponent(call.id)}/${call.method}`;
			const body = JSON.stringify(call.body ?? {});
			const timestamp = String(now());
			const nonceValue = nonce();
			const signature = await signOriginCall(options.secret, {
				timestamp,
				nonce: nonceValue,
				method: "POST",
				path,
				body,
			});
			const timeout = AbortSignal.timeout(options.timeoutMs ?? 15_000);
			const response = await send(new URL(path, base), {
				method: "POST",
				headers: {
					"content-type": "application/json",
					[ORIGIN_TIMESTAMP_HEADER]: timestamp,
					[ORIGIN_NONCE_HEADER]: nonceValue,
					[ORIGIN_SIGNATURE_HEADER]: signature,
				},
				body,
				signal: call.signal ? AbortSignal.any([call.signal, timeout]) : timeout,
			});
			const text = await response.text();
			let parsed: unknown = null;
			if (text) {
				try {
					parsed = JSON.parse(text);
				} catch {
					parsed = null;
				}
			}
			if (response.status !== 200) {
				const failure = (parsed ?? {}) as { error?: unknown; code?: unknown };
				throw new OriginShimError(
					response.status,
					typeof failure.error === "string"
						? failure.error
						: `Edge shim answered ${response.status}.`,
					typeof failure.code === "string" ? failure.code : undefined,
				);
			}
			return parsed as T;
		},
	};
}
