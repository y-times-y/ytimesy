import { WorkspaceId } from "#/domain/ids";
import type { MachineChange, MachineSizeId } from "#/domain/machine-size";
import { chatPlacement } from "../adapters/local-devices";
import { setThreadMachineSize } from "../adapters/thread-machine-size";
import type { WorkspaceMachines } from "./workspace-machines";

/**
 * The Super agent asked for another machine size for a thread. Its machine is
 * grown now, so the message that follows meets the new size and the answer is
 * what happened. The size is saved only when the thread has it, or will have
 * it with its first machine: a machine made later for it is made the same.
 */
export async function changeThreadMachine(
	machines: () => Pick<WorkspaceMachines, "growMachine">,
	thread: {
		readonly userId: string;
		readonly id: string;
		readonly providerRef?: string | null;
		readonly machineProvider?: string | null;
		readonly turnStatus?: string;
	},
	size: MachineSizeId,
	save: typeof setThreadMachineSize = setThreadMachineSize,
	placeOf: (
		userId: string,
		id: string,
	) => Promise<{ readonly place: string } | null> = chatPlacement,
): Promise<MachineChange> {
	if ((await placeOf(thread.userId, thread.id))?.place === "device")
		return { kind: "on-computer" };
	// Its first machine is being made right now, at the size it had.
	if (!thread.providerRef && thread.turnStatus === "running")
		return {
			kind: "refused",
			reason: "its first machine is still starting; try again in a minute",
		};
	if (!thread.providerRef)
		return (await save(thread.userId, thread.id, size))
			? { kind: "first-start" }
			: { kind: "refused", reason: "the thread is not one of this project's" };
	if (thread.machineProvider === "ec2") return { kind: "fixed-size" };
	const change = (await machines().growMachine?.(
		WorkspaceId(thread.providerRef),
		size,
		thread.userId,
	)) ?? { kind: "fixed-size" as const };
	if (change.kind === "grown" || change.kind === "same")
		await save(thread.userId, thread.id, size).catch(() =>
			console.warn("A thread's machine size was not saved.", {
				session: thread.id,
			}),
		);
	return change;
}

/**
 * A copy made while the first message was typed has the project's size: the
 * one picked with that message is given to it before anything runs in it.
 * A larger copy cannot shrink, so the thread then says what it really has.
 * Never fails the turn: it starts at the size it has.
 */
export async function giveFirstMachineItsSize(
	machines: Pick<WorkspaceMachines, "growMachine">,
	thread: {
		readonly userId: string;
		readonly id: string;
		readonly providerRef: string;
		readonly size: MachineSizeId;
	},
	save: typeof setThreadMachineSize = setThreadMachineSize,
): Promise<void> {
	try {
		const change = await machines.growMachine?.(
			WorkspaceId(thread.providerRef),
			thread.size,
			thread.userId,
		);
		if (change?.kind === "cannot-shrink")
			await save(thread.userId, thread.id, null);
	} catch {
		console.warn("A thread's first machine kept the size it was copied at.", {
			session: thread.id,
		});
	}
}
