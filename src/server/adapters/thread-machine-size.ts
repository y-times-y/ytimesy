import { type MachineSizeId, machineSizeId } from "#/domain/machine-size";
import { database } from "./database";

/**
 * A thread's own machine size, from its next machine start on (a new machine
 * is made at it; a running one is grown in place when smaller, never shrunk:
 * Freestyle resizes up, not down). Null when unset or the column is not there.
 */
export async function threadMachineSize(
	userId: string,
	sessionId: string,
): Promise<MachineSizeId | null> {
	try {
		const result = await database().query<{ machine_size: string | null }>(
			"select machine_size from agent_session where id=$1 and user_id=$2",
			[sessionId, userId],
		);
		const parsed = machineSizeId.safeParse(result.rows[0]?.machine_size);
		return parsed.success ? parsed.data : null;
	} catch {
		return null;
	}
}

export async function setThreadMachineSize(
	userId: string,
	sessionId: string,
	size: MachineSizeId | null,
): Promise<boolean> {
	const result = await database().query(
		"update agent_session set machine_size=$3 where id=$1 and user_id=$2 and parent_session_id is null returning id",
		[sessionId, userId, size],
	);
	return result.rows.length === 1;
}

/**
 * The size a person picked with a first message, for a thread that has no
 * machine yet. One that has a machine is resized instead (changeThreadMachine).
 */
export async function setFirstMachineSize(
	userId: string,
	sessionId: string,
	size: MachineSizeId,
): Promise<boolean> {
	const result = await database().query(
		"update agent_session set machine_size=$3 where id=$1 and user_id=$2 and parent_session_id is null and provider_ref is null returning id",
		[sessionId, userId, size],
	);
	return result.rows.length === 1;
}
