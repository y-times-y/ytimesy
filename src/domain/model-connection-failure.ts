/**
 * The model provider could not be reached at all (connection refused, DNS
 * failure, reset or unreachable network): no request got an answer. It is
 * raised after a couple of quick repeats and is final: the longer backoff
 * stays for answers the provider gave (rate limits, overloads).
 *
 * It carries no `cause` and no `code`: the AI SDK looks through both for a
 * network code and would retry for 30 s on its own.
 */
export class ModelConnectionFailure extends Error {
	constructor() {
		super("Couldn't reach the model provider.");
		this.name = "ModelConnectionFailure";
	}
}
