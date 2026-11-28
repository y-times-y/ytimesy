/**
 * Chrome's "Aw, Snap! Error code: 5" means the tab's renderer was killed
 * (usually out of memory); the page cannot report its own death. So a cheap
 * breadcrumb is kept in sessionStorage (heap size once a minute while the tab
 * is visible, marked clean on pagehide), and the next load in that tab reports
 * a run that never exited cleanly, with its last and peak heap. Sizes only,
 * never page content.
 */
export const HEAP_SAMPLE_MS = 60_000;
const KEY = "ytimesy-heap-watch";

export type HeapRecord = {
	readonly heapMB: number;
	readonly peakMB: number;
	readonly at: number;
	readonly clean: boolean;
};

export function heapMegabytes(source: {
	memory?: { usedJSHeapSize?: number };
}): number | null {
	const bytes = source.memory?.usedJSHeapSize;
	return typeof bytes === "number" && Number.isFinite(bytes)
		? Math.round(bytes / 1_048_576)
		: null;
}

export function nextHeapRecord(
	previous: HeapRecord | null,
	sample: { heapMB: number; at: number },
): HeapRecord {
	return {
		heapMB: sample.heapMB,
		peakMB: Math.max(previous?.peakMB ?? 0, sample.heapMB),
		at: sample.at,
		clean: false,
	};
}

export function lostRunReport(stored: unknown, now: number) {
	if (!stored || typeof stored !== "object") return null;
	const record = stored as Partial<HeapRecord>;
	if (record.clean !== false || typeof record.heapMB !== "number") return null;
	return {
		kind: "renderer-lost" as const,
		heapMB: record.peakMB ?? record.heapMB,
		lastSeenMsAgo: Math.max(0, now - (record.at ?? now)),
	};
}

function read(): unknown {
	try {
		return JSON.parse(sessionStorage.getItem(KEY) ?? "null");
	} catch {
		return null;
	}
}

function write(record: HeapRecord) {
	try {
		sessionStorage.setItem(KEY, JSON.stringify(record));
	} catch {}
}

function send(body: Record<string, unknown>) {
	try {
		const text = JSON.stringify({
			...body,
			path: window.location.pathname,
		});
		navigator.sendBeacon?.(
			"/api/client-error",
			new Blob([text], { type: "application/json" }),
		);
	} catch {}
}

/** Install once, after hydration. No-op where Chrome's heap size is not offered. */
export function startHeapWatch() {
	if (heapMegabytes(performance as never) === null) return;
	const lost = lostRunReport(read(), Date.now());
	if (lost)
		send({
			message: "The tab's previous run ended without a clean exit.",
			...lost,
		});
	let record: HeapRecord | null = null;
	const sample = () => {
		if (document.visibilityState === "hidden") return;
		const heapMB = heapMegabytes(performance as never);
		if (heapMB === null) return;
		record = nextHeapRecord(record, { heapMB, at: Date.now() });
		write(record);
	};
	sample();
	setInterval(sample, HEAP_SAMPLE_MS);
	window.addEventListener("pagehide", () => {
		if (record) write({ ...record, clean: true });
	});
	window.addEventListener("pageshow", (event) => {
		if (event.persisted) sample();
	});
}
