import { AsyncLocalStorage } from "node:async_hooks";
import { isDevelopmentEnvironment } from "#/domain/development-environment";
import { tokenMatches } from "#/domain/test-account";
import { requestShape, turnSpan } from "./turn-timing";

/**
 * Development diagnostics (YTIMESY_DEBUG_STEP_TIMING=1, development only): one log line per
 * durable model step (and per chat send and its turn's wake on the web Worker)
 * with the wall time spent in each named phase. Spans may
 * overlap (parallel queries, provider calls inside a tool), so their sums are
 * attribution, not a partition of the step. Disabled, every helper is a pass-through.
 */
type Span = { count: number; ms: number; maxMs: number; firstAt: number };
type Trace = {
	startedAt: number;
	spans: Map<string, Span>;
	/** The first individual provider calls, in start order: [at, ms, label]. */
	calls: [number, number, string][];
	/** Spans started and not yet ended, by name. */
	open: Map<string, number>;
};

const traces = new AsyncLocalStorage<Trace>();

export function stepTimingEnabled() {
	return (
		process.env.YTIMESY_DEBUG_STEP_TIMING === "1" && isDevelopmentEnvironment()
	);
}

let colo: Promise<string> | undefined;
/** Where this isolate runs: database and provider round trips depend on it. */
function isolateColo() {
	colo ??= fetch("https://www.cloudflare.com/cdn-cgi/trace", {
		signal: AbortSignal.timeout(2_000),
	})
		.then((response) => response.text())
		.then((text) => /^colo=(\w+)$/m.exec(text)?.[1] ?? "unknown")
		.catch(() => "unknown");
	return colo;
}

/**
 * A production request may be traced too, by whoever holds the synthetic
 * test account's capability token (docs/testing-live.md): it sends it as
 * `x-ytimesy-trace`, and the Worker keeps only its hash. Lines carry phase
 * names, timings and SQL statement shapes (placeholders), never values.
 */
export function requestTraceAllowed(
	presented: string | null | undefined,
	env: Record<string, string | undefined> = process.env,
) {
	const expected = env.YTIMESY_TEST_SESSION_TOKEN_SHA256;
	return Boolean(presented && expected && tokenMatches(presented, expected));
}

/** The running trace's spans as a Server-Timing header value; null outside one. */
export function serverTimingHeader(): string | null {
	const trace = traces.getStore();
	if (!trace) return null;
	const name = (span: string) =>
		span.replace(/[^A-Za-z0-9_-]+/g, "-").slice(0, 40) || "span";
	const entries = [...trace.spans]
		.sort((a, b) => b[1].ms - a[1].ms)
		.slice(0, 20)
		.map(
			([span, timing]) =>
				`${name(span)};dur=${timing.ms};desc="${timing.count} call${timing.count === 1 ? "" : "s"}"`,
		);
	return [`total;dur=${Date.now() - trace.startedAt}`, ...entries].join(", ");
}

export async function withStepTrace<T>(
	meta: Record<string, string | number | boolean | null | undefined>,
	run: () => Promise<T>,
	/** Trace even outside development (a request traced with the test token). */
	force = false,
): Promise<T> {
	if (!force && !stepTimingEnabled()) return run();
	const trace: Trace = {
		startedAt: Date.now(),
		spans: new Map(),
		calls: [],
		open: new Map(),
	};
	const line = (extra: Record<string, unknown>) =>
		JSON.stringify({
			...meta,
			...extra,
			startedAt: trace.startedAt,
			totalMs: Date.now() - trace.startedAt,
			spans: Object.fromEntries(
				[...trace.spans].map(([name, span]) => [
					name,
					[span.count, span.ms, span.maxMs, span.firstAt],
				]),
			),
			calls: trace.calls,
		});
	// A run still going after a while logs what it finished and what is
	// still in flight (calls with -1 ms), so a hang names its call.
	const slow = setTimeout(
		() =>
			console.log(
				"step-timing",
				line({ pending: Object.fromEntries(trace.open) }),
			),
		STEP_TRACE_SLOW_MS,
	);
	try {
		return await traces.run(trace, run);
	} finally {
		clearTimeout(slow);
		console.log("step-timing", line({ colo: await isolateColo() }));
		// The handoff's phases alone, so a long step's line is never too big to read.
		const handoff = [...trace.spans].filter(([name]) =>
			/^(commit|handoff|publish):|^turn:(commit|finalize|stopCommands|publication)/.test(
				name,
			),
		);
		if (handoff.length)
			console.log(
				"handoff-timing",
				JSON.stringify(
					Object.fromEntries(
						handoff.map(([name, span]) => [
							name,
							[trace.startedAt + span.firstAt, span.ms, span.count],
						]),
					),
				),
			);
	}
}

/** When a traced run is logged before it ends (withStepTrace). */
const STEP_TRACE_SLOW_MS = 15_000;

/** Records a duration measured elsewhere (a model call, a tool) in the current trace. */
export function recordStepTiming(name: string, ms: number, startedAt?: number) {
	const trace = traces.getStore();
	if (!trace) return;
	const span = trace.spans.get(name);
	const at = (startedAt ?? Date.now() - ms) - trace.startedAt;
	if (span) {
		span.count++;
		span.ms += ms;
		span.maxMs = Math.max(span.maxMs, ms);
	} else trace.spans.set(name, { count: 1, ms, maxMs: ms, firstAt: at });
}

/**
 * Times a named phase: in development's step trace, and (always) as a span
 * of the running durable step's turn-timing line (turnSpan).
 */
export async function timed<T>(name: string, run: () => Promise<T>) {
	const trace = traces.getStore();
	if (!trace) return turnSpan(name, run);
	const startedAt = Date.now();
	trace.open.set(name, (trace.open.get(name) ?? 0) + 1);
	try {
		return await turnSpan(name, run);
	} finally {
		const left = (trace.open.get(name) ?? 1) - 1;
		if (left) trace.open.set(name, left);
		else trace.open.delete(name);
		recordStepTiming(name, Date.now() - startedAt, startedAt);
	}
}

/** Like timed, and also lists the call itself (first 80 per step) with a short label. */
export async function timedCall<T>(
	name: string,
	label: string,
	run: () => Promise<T>,
) {
	const trace = traces.getStore();
	const startedAt = Date.now();
	// Listed at its start (-1 ms while in flight), so a hang shows its call.
	const call: [number, number, string] | undefined =
		trace && trace.calls.length < 80
			? [
					startedAt - trace.startedAt,
					-1,
					label.replace(/\s+/g, " ").slice(0, 70),
				]
			: undefined;
	if (call) trace?.calls.push(call);
	try {
		return await timed(name, run);
	} finally {
		if (call) call[1] = Date.now() - startedAt;
	}
}

/** Times every request through a fetch, named by method and a coarse path shape. */
export function timedFetch(prefix: string, transport: typeof fetch) {
	return (async (request: RequestInfo | URL, init?: RequestInit) => {
		if (!traces.getStore()) return transport(request, init);
		const [method, shape] = requestShape(request, init).split(" ");
		let detail = "";
		try {
			const body = JSON.parse(String(init?.body ?? "{}"));
			detail = String(body.command ?? body.path ?? body.state ?? "");
		} catch {}
		return timedCall(
			`${prefix}:${method} ${shape}`,
			`${method} ${shape.split("/").pop()} ${detail}`,
			() => transport(request, init),
		);
	}) as typeof fetch;
}
