import type { FolderCheck } from "../../domain/folder-access";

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

/** Where a project folder's failed look is recorded, the same way: codes only, never the folder. */
let folderSink: ((check: FolderCheck) => void) | null = null;

export function setFolderCheckSink(
	next: ((check: FolderCheck) => void) | null,
) {
	folderSink = next;
}

export function noteFolderCheck(check: FolderCheck) {
	try {
		folderSink?.(check);
	} catch {
		// Diagnostics are best effort.
	}
}
