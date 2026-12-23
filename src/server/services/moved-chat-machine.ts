import { WorkspaceId } from "#/domain/ids";
import { machineWork } from "./chat-machine-work";
import type { WorkspaceMachines } from "./workspace-machines";

/** A chat's cloud machine, as the database knows it. */
export type ChatMachine = {
	/** The chat is on a computer: nothing runs for it in the cloud. */
	readonly onComputer: boolean;
	/** The machine's id, or null when the chat is bound to none. */
	readonly ref: string | null;
	/** The machine of this id was made under this chat's own name. */
	readonly named: boolean;
	/** Something other than this chat and its helpers is bound to it. */
	readonly shared: boolean;
	/** The chat ran in the cloud, so its files are or were on a machine. */
	readonly ranInCloud: boolean;
	/** Where each repository of its project is checked out. */
	readonly checkouts: readonly string[];
};

/** `found` names the work; empty with `ok: false` means the machine could not be checked. */
export type MachineVerdict =
	| { readonly ok: true }
	| { readonly ok: false; readonly found: readonly string[] };

const UNCHECKED: MachineVerdict = { ok: false, found: [] };

/** Looks at every checkout; anything not looked at is not clean. */
async function look(
	machines: Pick<WorkspaceMachines, "ensureRunning" | "exec">,
	ref: string,
	checkouts: readonly string[],
): Promise<MachineVerdict> {
	if (!checkouts.length) return UNCHECKED;
	const found: string[] = [];
	for (const directory of checkouts) {
		const work = await machineWork(machines, WorkspaceId(ref), directory);
		if (!work.checked) return UNCHECKED;
		found.push(...work.found);
	}
	return found.length ? { ok: false, found } : { ok: true };
}

/** Before a chat leaves the cloud: whether its machine holds work nobody else has. Deletes nothing. */
export async function chatMachineWork(
	machines: Pick<WorkspaceMachines, "ensureRunning" | "exec">,
	machine: ChatMachine,
): Promise<MachineVerdict> {
	if (!machine.ref) return machine.ranInCloud ? UNCHECKED : { ok: true };
	return look(machines, machine.ref, machine.checkouts);
}

/**
 * Before a chat goes to the cloud again: its old machine, which its next turn
 * would find by name with the files of before, is deleted. Only after a clean
 * check, and only when it is this chat's own by id and by name. A machine that
 * does not start is passed over only when the provider itself says that this
 * very id no longer exists; an error that reads like it is not enough.
 */
export async function removeChatMachine(
	machines: Pick<
		WorkspaceMachines,
		"ensureRunning" | "exec" | "destroy" | "confirmedGone"
	>,
	machine: ChatMachine | null,
): Promise<MachineVerdict> {
	// A chat that is in the cloud keeps its machine: the commit refuses that move.
	if (!machine?.onComputer || !machine.ref) return { ok: true };
	if (!machine.named || machine.shared) return UNCHECKED;
	const id = WorkspaceId(machine.ref);
	try {
		await machines.ensureRunning(id);
	} catch {
		const gone = await machines.confirmedGone?.(id).catch(() => false);
		return gone === true ? { ok: true } : UNCHECKED;
	}
	const verdict = await look(
		{ exec: machines.exec, ensureRunning: async () => id },
		machine.ref,
		machine.checkouts,
	);
	if (!verdict.ok) return verdict;
	try {
		await machines.destroy(id);
		return { ok: true };
	} catch {
		return UNCHECKED;
	}
}
