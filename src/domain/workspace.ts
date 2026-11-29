/**
 * Freestyle `exec` and `fs.writeTextFile` boot a paused VM. Reads do not.
 * Callers that only need a transcript must not mutate the guest.
 */
export function guestMutationBlockedReason(state: string): string | null {
	if (state === "paused" || state === "stopped") {
		return "Workspace VM is paused.";
	}
	return null;
}
