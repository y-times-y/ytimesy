/**
 * The edge addresses a box may use, in order of preference: the origin's
 * private address first (the edge hands it out at register, or the box's
 * environment names it), the public Worker hostname last (docs/aws-origin-plan.md,
 * "Box discovery and fallback"). A failed address cools off with a growing
 * backoff and is tried again after it; an address that works is trusted again
 * at once. The public Worker is always the last candidate and is never
 * skipped: cooling only reorders.
 */
export type EdgeEndpointsOptions = {
	readonly now?: () => number;
	readonly baseBackoffMs?: number;
	readonly maxBackoffMs?: number;
	/** 0..1, for jitter (tests pass a constant). */
	readonly random?: () => number;
};

const CONNECT_ERROR_CODES: ReadonlySet<string> = new Set([
	"ECONNREFUSED",
	"ECONNRESET_BEFORE_SEND",
	"ENOTFOUND",
	"EAI_AGAIN",
	"EHOSTUNREACH",
	"ENETUNREACH",
	"ETIMEDOUT",
	"UND_ERR_CONNECT_TIMEOUT",
	"ERR_TLS_CERT_ALTNAMES_INVALID",
	"EPROTO",
]);

/**
 * Whether a failed fetch never reached the server (refused, unresolvable,
 * unreachable, connect timeout), so the same request may go to the next
 * address without being doubled. Any other failure is not repeated: it may
 * have reached a handler that already wrote.
 */
export function connectPhaseFailure(error: unknown): boolean {
	let current: unknown = error;
	for (let depth = 0; depth < 4 && current; depth++) {
		const code = (current as { code?: unknown }).code;
		if (typeof code === "string" && CONNECT_ERROR_CODES.has(code)) return true;
		current = (current as { cause?: unknown }).cause;
	}
	return false;
}

/** A response that says the origin was not reached or not serving (cloudflared's 502/530): nothing ran, so the call may go elsewhere. */
export const UNREACHED_STATUSES: ReadonlySet<number> = new Set([502, 530]);

const MAX_ORIGINS = 4;

/** The http(s) base URLs of a list (comma separated text or an array), without duplicates. */
export function parseEdgeUrls(value: unknown): string[] {
	const items = Array.isArray(value)
		? value
		: typeof value === "string"
			? value.split(",")
			: [];
	const urls: string[] = [];
	for (const item of items) {
		if (typeof item !== "string") continue;
		try {
			const url = new URL(item.trim());
			if (url.protocol !== "http:" && url.protocol !== "https:") continue;
			if (url.username || url.password) continue;
			const base = url.origin;
			if (!urls.includes(base)) urls.push(base);
		} catch {}
	}
	return urls.slice(0, MAX_ORIGINS + 1);
}

export class EdgeEndpoints {
	private urls: string[];
	private readonly cooling = new Map<
		string,
		{ failures: number; until: number }
	>();
	private readonly now: () => number;
	private readonly base: number;
	private readonly max: number;
	private readonly random: () => number;

	/**
	 * @param preferred origin addresses to try first, in order (may be empty)
	 * @param publicUrl the public Worker hostname: always the last candidate
	 */
	constructor(
		preferred: readonly string[],
		private readonly publicUrl: string,
		options: EdgeEndpointsOptions = {},
	) {
		this.now = options.now ?? Date.now;
		this.base = options.baseBackoffMs ?? 1_000;
		this.max = options.maxBackoffMs ?? 60_000;
		this.random = options.random ?? Math.random;
		this.urls = [];
		this.adopt(preferred);
	}

	/** The configured order (preferred first, the public Worker last). */
	list(): readonly string[] {
		return this.urls;
	}

	/**
	 * Replaces the preferred addresses (what the edge handed out at register).
	 * An empty list sends the box back to the public Worker only. Returns
	 * whether the first candidate changed.
	 */
	adopt(preferred: readonly string[]): boolean {
		const before = this.urls[0];
		const publicOrigin = new URL(this.publicUrl).origin;
		const next = parseEdgeUrls(preferred).filter((url) => url !== publicOrigin);
		this.urls = [...next, publicOrigin];
		for (const url of [...this.cooling.keys()])
			if (!this.urls.includes(url)) this.cooling.delete(url);
		return this.candidates()[0] !== before;
	}

	/**
	 * Addresses to try now: those not cooling, in preference order, then those
	 * cooling (soonest to recover first), so a call always has something to try.
	 */
	candidates(): string[] {
		const now = this.now();
		const ready: string[] = [];
		const waiting: { url: string; until: number }[] = [];
		for (const url of this.urls) {
			const state = this.cooling.get(url);
			if (!state || state.until <= now) ready.push(url);
			else waiting.push({ url, until: state.until });
		}
		waiting.sort((a, b) => a.until - b.until);
		return [...ready, ...waiting.map((entry) => entry.url)];
	}

	preferred(): string {
		return this.candidates()[0] ?? new URL(this.publicUrl).origin;
	}

	failed(url: string) {
		const origin = new URL(url).origin;
		if (!this.urls.includes(origin)) return;
		const failures = (this.cooling.get(origin)?.failures ?? 0) + 1;
		const backoff = Math.min(this.max, this.base * 2 ** (failures - 1));
		// +-20% so many boxes that lost the same origin do not return together.
		const jitter = 1 + (this.random() - 0.5) * 0.4;
		this.cooling.set(origin, {
			failures,
			until: this.now() + Math.round(backoff * jitter),
		});
	}

	succeeded(url: string) {
		this.cooling.delete(new URL(url).origin);
	}

	/**
	 * `fetch` that fails over: a request to any of these addresses is sent to
	 * the best candidate, and on to the next when it was not reached (connect
	 * failure, or cloudflared's 502/530). A request that may have reached a
	 * handler is never repeated; it marks its address as failed so the NEXT
	 * call goes elsewhere. Requests to other hosts pass through untouched.
	 */
	wrap(send: typeof fetch): typeof fetch {
		return (async (input: RequestInfo | URL, init?: RequestInit) => {
			const source = new URL(
				typeof input === "string" || input instanceof URL ? input : input.url,
			);
			if (!this.urls.includes(source.origin)) return send(input, init);
			const rest = `${source.pathname}${source.search}`;
			const candidates = this.candidates();
			for (const [index, base] of candidates.entries()) {
				const last = index === candidates.length - 1;
				const target = new URL(rest, base);
				try {
					const response = await send(
						typeof input === "string" || input instanceof URL
							? target.href
							: new Request(target, input),
						init,
					);
					if (UNREACHED_STATUSES.has(response.status) && !last) {
						await response.body?.cancel().catch(() => undefined);
						this.failed(base);
						continue;
					}
					if (UNREACHED_STATUSES.has(response.status)) this.failed(base);
					else this.succeeded(base);
					return response;
				} catch (error) {
					if (init?.signal?.aborted) throw error;
					this.failed(base);
					if (last || !connectPhaseFailure(error)) throw error;
				}
			}
			throw new Error("No edge address to try.");
		}) as typeof fetch;
	}
}
