import { call } from "./api";

export type MachineScope = {
	readonly projectId: string;
	readonly sessionId: string;
};

/**
 * Reads something off a thread's machine. A machine asleep answers nothing
 * (`null`): it is started, once, and asked again. Null still when the thread
 * has no machine.
 */
export async function fromMachine<T>(
	scope: MachineScope,
	read: () => Promise<T | null>,
	onWaking: () => void,
): Promise<T | null> {
	const first = await read();
	if (first !== null) return first;
	onWaking();
	const { ready } = await call<{ ready: boolean }>("wakeMachine", scope);
	return ready ? read() : null;
}
