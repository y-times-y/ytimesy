import { plainServerMessage } from "#/domain/failure-message";

export const CONNECTION_LOST = "Couldn't connect. Check your connection.";
export const SOMETHING_FAILED = "Something went wrong. Try again.";

const UNREACHABLE =
	/failed to fetch|networkerror|load failed|network request failed/i;

/** The desktop app's bridge puts these words before the app's own message. */
const BRIDGE_PREFIX = /^Error invoking remote method '[^']*': (?:\w*Error: )?/;

/** True for a request that never reached the server. */
export function neverReachedServer(error: unknown): boolean {
	return (
		error instanceof TypeError ||
		(error instanceof Error && UNREACHABLE.test(error.message))
	);
}

/**
 * What a control says about a failure: the server's own reason when it is
 * written for people, else one plain line. Never a validation blob or the
 * database's words (plainServerMessage). Undefined without an error.
 */
export function shownError(
	error: unknown,
	fallback = SOMETHING_FAILED,
): string | undefined {
	if (!error) return undefined;
	if (neverReachedServer(error)) return CONNECTION_LOST;
	// A server function can reject with a bare Response or an empty Error.
	const message =
		error instanceof Error && typeof error.message === "string"
			? error.message.replace(BRIDGE_PREFIX, "").trim()
			: "";
	return message ? plainServerMessage(message) : fallback;
}
