import { AsyncLocalStorage } from "node:async_hooks";
import { verifyDeviceIdentity } from "#/domain/turn-box-grant";

/**
 * Which computer a web request comes from (docs/local-execution.md, "Remote
 * starts"). The desktop app's main process adds its device identity (the
 * signed `ytdi1` token, never readable by the page) to the app's own
 * requests in this header; anything without a valid one (a browser, a phone,
 * another app) is not that computer. The server accepts the claim only when
 * the identity verifies and belongs to the signed-in user.
 */
export const DEVICE_REQUEST_HEADER = "x-ytimesy-device";

type Scope = {
	/**
	 * Present inside a web request: the `x-ytimesy-device` value it carried
	 * (null: none). Absent outside one (a job, the edge, a wake), which is the
	 * cloud's own work.
	 */
	readonly presented?: string | null;
	/** Tests: the verified caller, without a header. */
	readonly caller?: string | null | undefined;
	readonly queuedDelivery?: boolean;
};

const scope = new AsyncLocalStorage<Scope>();

/**
 * Runs one web request (src/server.ts): what its device header said is read
 * later, where a turn is queued. Anything running outside this is not a
 * request.
 */
export function withWebRequestDevice<T>(headers: Headers, run: () => T): T {
	return scope.run(
		{ ...scope.getStore(), presented: headers.get(DEVICE_REQUEST_HEADER) },
		run,
	);
}

/** Runs `run` as the given caller (null: a request with no device; undefined: no request). */
export function withCallerDevice<T>(
	caller: string | null | undefined,
	run: () => T,
): T {
	return scope.run({ ...scope.getStore(), caller }, run);
}

/**
 * Runs `run` as the delivery of a message the chat's own queue already held:
 * the request that queued it was checked when it arrived.
 */
export function withQueuedDelivery<T>(run: () => T): T {
	return scope.run({ ...scope.getStore(), queuedDelivery: true }, run);
}

export function inQueuedDelivery() {
	return scope.getStore()?.queuedDelivery === true;
}

/**
 * The computer the current request proves it is, for this user: its device id;
 * null for a request that does not prove one; undefined when no request is
 * involved at all (the cloud's own work).
 */
export async function callerDeviceId(
	userId: string,
	env: NodeJS.ProcessEnv = process.env,
): Promise<string | null | undefined> {
	const store = scope.getStore();
	if (store && "caller" in store) return store.caller;
	// Outside a web request there is no caller: the cloud's own work.
	if (!store || !("presented" in store)) return undefined;
	const presented = store.presented;
	const publicKey = env.TURN_BOX_EDGE_PUBLIC_KEY?.trim();
	if (!presented || !publicKey) return null;
	const identity = await verifyDeviceIdentity(publicKey, presented);
	return identity && identity.userId === userId ? identity.deviceId : null;
}
