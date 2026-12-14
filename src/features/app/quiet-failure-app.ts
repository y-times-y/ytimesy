import {
	QUIET_PROCESSES,
	type QuietFailureInput,
	type QuietFailureKind,
} from "#/domain/quiet-failure";

/** The kinds only the desktop app's own processes report (docs/quiet-failures.md). */
const APP_KINDS: readonly QuietFailureKind[] = [
	"main-error",
	"renderer-gone",
	"worker-error",
	"turn-failed",
	"tool-failed",
];

type AppFailure = {
	kind?: unknown;
	control?: unknown;
	field?: unknown;
	errorClass?: unknown;
	process?: unknown;
};

/**
 * Reports the desktop app's own failures (its main process, renderer and
 * local runner; desktop packages/desktop/src/app-quiet-failures.ts) as the
 * page's own: the same consent, limits and session. Only the listed fields
 * are read; the event builder keeps only words from its lists.
 */
export function relayAppQuietFailures(
	bridge: {
		onQuietFailure?: (listener: (failure: unknown) => void) => () => void;
	} | null,
	report: (input: QuietFailureInput) => void,
): () => void {
	const off = bridge?.onQuietFailure?.((value) => {
		if (!value || typeof value !== "object") return;
		const failure = value as AppFailure;
		if (!APP_KINDS.includes(failure.kind as QuietFailureKind)) return;
		if (!QUIET_PROCESSES.includes(failure.process as never)) return;
		report({
			kind: failure.kind as QuietFailureKind,
			...(typeof failure.control === "string"
				? { control: failure.control as QuietFailureInput["control"] }
				: {}),
			...(typeof failure.field === "string"
				? { field: failure.field as QuietFailureInput["field"] }
				: {}),
			...(typeof failure.errorClass === "string"
				? { error: { name: failure.errorClass } }
				: {}),
			process: failure.process as QuietFailureInput["process"],
		});
	});
	return () => off?.();
}
