/**
 * `Server-Timing` for the hops of a live read from a computer (the website's
 * servers, the edge, the computer's hub), so the browser's network panel shows
 * where the time of each read went, in production as on a replica. Names are
 * fixed tokens and values are durations: nothing about a chat ever goes in.
 */

const TOKEN = /^[A-Za-z0-9_-]{1,32}$/;

export type ServerTiming = {
	/** Adds `ms` to the hop `name` (a hop measured twice is the sum). */
	add(name: string, ms: number): void;
	/** Runs `work` and adds its time to `name`, also when it fails. */
	time<T>(name: string, work: () => Promise<T>): Promise<T>;
	/** `name;dur=12.3, ...` in the order the hops were first recorded. */
	header(): string;
};

const round = (ms: number) => Math.round(Math.max(0, ms) * 10) / 10;

export function createServerTiming(
	now: () => number = () => performance.now(),
): ServerTiming {
	const hops = new Map<string, number>();
	const add = (name: string, ms: number) => {
		if (!TOKEN.test(name) || !Number.isFinite(ms)) return;
		hops.set(name, (hops.get(name) ?? 0) + ms);
	};
	return {
		add,
		async time(name, work) {
			const started = now();
			try {
				return await work();
			} finally {
				add(name, now() - started);
			}
		},
		header: () =>
			[...hops].map(([name, ms]) => `${name};dur=${round(ms)}`).join(", "),
	};
}

/** An upstream hop's entries, each renamed `prefix + name`; anything that is not a plain entry is dropped. */
function renamed(upstream: string, prefix: string) {
	return upstream
		.split(",")
		.map((part) => part.trim())
		.flatMap((part) => {
			const match = /^([A-Za-z0-9_-]{1,32});dur=(\d+(?:\.\d+)?)$/.exec(part);
			return match ? [`${prefix}${match[1]};dur=${match[2]}`] : [];
		});
}

/**
 * The response with a `Server-Timing` header of these hops, followed by an
 * upstream hop's own (renamed with `prefix`). The body is passed on as it is,
 * never read; a response whose headers are frozen (a fetched one) is rewrapped.
 */
export function withServerTiming(
	response: Response,
	timing: ServerTiming,
	upstream?: { upstream: string | null; prefix: string },
): Response {
	const entries = [
		timing.header(),
		...(upstream?.upstream ? renamed(upstream.upstream, upstream.prefix) : []),
	].filter(Boolean);
	if (!entries.length) return response;
	const headers = new Headers(response.headers);
	headers.set("server-timing", entries.join(", "));
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
}
