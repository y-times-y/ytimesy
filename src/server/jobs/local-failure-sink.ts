/**
 * Where a failed turn on this computer reports its error class (never its
 * message): the desktop runner sets it, and the app records it content-free in
 * its local diagnostics log (Help > Diagnostics). Unset anywhere else, so a
 * cloud turn calls into nothing.
 */
let sink: ((error: unknown) => void) | null = null;

export function setLocalFailureSink(next: ((error: unknown) => void) | null) {
	sink = next;
}

/** Never throws: a failing sink must not change how the turn ends. */
export function noteLocalTurnFailure(error: unknown) {
	try {
		sink?.(error);
	} catch {
		// Diagnostics are best effort.
	}
}
