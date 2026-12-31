/**
 * A reason a key or an endpoint did not work, written for the person in
 * Settings. Anything else a save or a test throws stays on the server.
 */
export class ModelConnectionProblem extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ModelConnectionProblem";
	}
}

/** The reason inside whatever wrapped it; null when there is none for the person. */
export function modelConnectionProblem(error: unknown): string | null {
	for (let at = error, depth = 0; at instanceof Error && depth < 6; depth++) {
		if (at instanceof ModelConnectionProblem) return at.message;
		at = at.cause;
	}
	return null;
}

/** The endpoint answered its model list with an error status. */
export function modelListProblem(status: number, host: string): string {
	if (status === 401 || status === 403)
		return `${host} refused this API key (HTTP ${status}).`;
	if (status === 404)
		return `No model list at this address (HTTP 404). Most addresses end in /v1.`;
	if (status === 429) return `${host} is limiting requests. Try again soon.`;
	return `${host} answered with an error (HTTP ${status}).`;
}
