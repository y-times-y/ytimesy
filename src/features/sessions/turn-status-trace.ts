/**
 * Who last said whether the open chat runs, for the working-state journeys: a
 * status that is wrong for a moment is gone before anyone can look. Written
 * only while a journey has put the list on the page; nothing otherwise. No
 * content: chat id starts, statuses and counts.
 */
type TracedWindow = { __turnStatusTrace?: string[] };

export function noteTurnStatus(writer: string, detail: () => unknown) {
	if (typeof window === "undefined") return;
	const trace = (window as unknown as TracedWindow).__turnStatusTrace;
	if (!trace) return;
	trace.push(
		`${Math.round(performance.now())} ${writer} ${JSON.stringify(detail())}`,
	);
	if (trace.length > 200) trace.shift();
}
