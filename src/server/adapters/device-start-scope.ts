import { AsyncLocalStorage } from "node:async_hooks";

/**
 * A computer's own send (local-first phase 2): the desktop app starts the
 * turn on the computer first and registers the same send here with the turn
 * id it chose. Inside this scope `enqueueApiTurn` creates THAT turn, already
 * running under a lease for the computer, instead of a queued one with a new
 * id: the old claim path never sees it, so the turn runs once (exactly once
 * by the shared id). Outside it nothing changes.
 */
export type DeviceStart = {
	readonly turnId: string;
	readonly leaseId: string;
	/** The computer's own start time for the message (ms), kept on the stored message. */
	readonly startedAt?: number;
};

const scope = new AsyncLocalStorage<DeviceStart>();

export function withDeviceStart<T>(start: DeviceStart, run: () => T): T {
	return scope.run(start, run);
}

export function currentDeviceStart(): DeviceStart | undefined {
	return scope.getStore();
}
