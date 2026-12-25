import type { Freestyle } from "freestyle";
import { database } from "../database";

/** A cleanup asked to delete a machine a project still names. */
export class MachineStillInUse extends Error {
	constructor(readonly vmId: string) {
		super("This machine is a project's current build machine; it was kept.");
		this.name = "MachineStillInUse";
	}
}

/**
 * The one rule for what a cleanup may delete: never the machine a ready
 * project's environment was built on. Asked right before the delete, whatever
 * the cleanup's own query said earlier.
 */
export async function machineInUse(vmId: string): Promise<boolean> {
	const { rows } = await database().query<{ in_use: boolean }>(
		"select exists(select 1 from workspace where provider_ref=$1 and status='ready') as in_use",
		[vmId],
	);
	return rows[0]?.in_use === true;
}

/** The same rule for images: never the one a project's new chats start from. */
export async function snapshotInUse(snapshotId: string): Promise<boolean> {
	const { rows } = await database().query<{ in_use: boolean }>(
		"select exists(select 1 from workspace where template_snapshot_id=$1) as in_use",
		[snapshotId],
	);
	return rows[0]?.in_use === true;
}

/** How a cleanup deletes an image: kept (false) while a project starts from it. */
export async function deleteUnusedSnapshot(
	client: Freestyle,
	snapshotId: string,
	inUse: (snapshotId: string) => Promise<boolean> = snapshotInUse,
): Promise<boolean> {
	if (await inUse(snapshotId)) return false;
	await client.vms.snapshots.delete(snapshotId);
	return true;
}

/**
 * How every cleanup (a sweep, an eviction, a finished build) deletes a
 * machine. A chat's or an account's own removal goes through
 * WorkspaceMachines.destroy instead; tests/machine-deletes.test.ts keeps any
 * other call out.
 */
export async function deleteUnusedVm(
	client: Freestyle,
	vmId: string,
	inUse: (vmId: string) => Promise<boolean> = machineInUse,
): Promise<void> {
	if (await inUse(vmId)) throw new MachineStillInUse(vmId);
	await client.vms.ref(vmId).delete();
}
