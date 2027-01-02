import { agentSessionMachineSlug } from "#/domain/agent-session";
import { freestyleSnapshotId } from "#/domain/ec2-template";
import { WorkspaceId } from "#/domain/ids";
import { ec2WorkspacesAllowedFor } from "#/domain/machine-provider";
import type { MachineSizeId } from "#/domain/machine-size";
import {
	agentSessionHasItems,
	agentSessionMetadataForOwner,
} from "../adapters/agent-sessions";
import {
	claimMachinePrewarm,
	finishMachinePrewarm,
	unusedMachinePrewarms,
} from "../adapters/machine-prewarm";
import { projectMachineSize } from "../adapters/project-machine-size";
import { threadMachineSize } from "../adapters/thread-machine-size";
import { workspaceForProject } from "../adapters/workspaces";
import { isActiveYSquaredChat } from "../adapters/y-mode";
import { MachineChatMovedError } from "./errors";
import type { WorkspaceMachines } from "./workspace-machines";

async function predictedToSkipFreestyle(
	predict: (
		userId: string,
		size: MachineSizeId | undefined,
	) => Promise<boolean>,
	userId: string,
	size: MachineSizeId | undefined,
) {
	try {
		return (await predict(userId, size)) === true;
	} catch {
		return false;
	}
}

async function predictFreestyleSkippedLive(
	userId: string,
	size: MachineSizeId | undefined,
) {
	const live = await import("../adapters/ec2-workspace/placement-live");
	return live.predictFreestyleSkippedFor(userId, size);
}

/**
 * Copies an empty new chat's machine from its project template while its
 * first message is typed, so the first turn finds it by its slug instead of
 * waiting 2-4 s for the copy (and its resize). The chat's row is left
 * without the machine (bindAgentSessionMachine names it), so the turn still
 * treats the copy as fresh: an early first request stays possible. The copy
 * goes through the same usage admission as any other.
 */
export async function prewarmChatMachine(
	machines: Pick<WorkspaceMachines, "provisionSession">,
	input: { userId: string; projectId: string; sessionId: string },
	env: Parameters<typeof ec2WorkspacesAllowedFor>[0] = process.env,
	/**
	 * True when placement at the first turn would not choose Freestyle (so the
	 * copy would be an orphan). Read-only; any failure means "prewarm as today".
	 */
	predictSkipped: (
		userId: string,
		size: MachineSizeId | undefined,
	) => Promise<boolean> = predictFreestyleSkippedLive,
): Promise<"started" | "skipped"> {
	// A user whose new workspaces start on EC2 gets them from placement at the first turn: a
	// Freestyle copy made here would pin the chat to Freestyle and hold a 16-32 GiB VM for nothing.
	const ec2 = ec2WorkspacesAllowedFor(env, input.userId);
	if (ec2.enabled && ec2.preferred) return "skipped";
	// Only whether the chat is empty is asked: its transcript is not read.
	const session = await agentSessionMetadataForOwner(
		input.userId,
		input.sessionId,
	);
	if (
		!session ||
		session.projectId !== input.projectId ||
		session.parentSessionId ||
		session.providerRef ||
		session.turnStatus === "running" ||
		(await agentSessionHasItems(input.userId, input.sessionId))
	)
		return "skipped";
	const [workspace, ownSize, projectSize, ySquared] = await Promise.all([
		workspaceForProject(input.userId, input.projectId),
		threadMachineSize(input.userId, input.sessionId),
		projectMachineSize(input.userId, input.projectId),
		// Y² never gets a machine (it reads only the database).
		isActiveYSquaredChat(input.userId, input.projectId, session),
	]);
	const size = ownSize ?? projectSize;
	// An EC2 template ref is not a Freestyle snapshot: the chat boots fresh at its first turn.
	const snapshotId = freestyleSnapshotId(workspace?.templateSnapshotId);
	if (!snapshotId || ySquared) return "skipped";
	if (!(await claimMachinePrewarm(input.userId, input.sessionId)))
		return "skipped";
	// The first turn would place this chat on EC2 (Freestyle full or this user
	// queued): a copy now would be an orphan holding a 16 GiB disk. Marked
	// swept so nothing waits for it; the first turn decides again on its own.
	if (await predictedToSkipFreestyle(predictSkipped, input.userId, size)) {
		await finishMachinePrewarm(input.sessionId, { swept: true });
		return "skipped";
	}
	try {
		const vmId = await machines.provisionSession(
			agentSessionMachineSlug(input.sessionId),
			snapshotId,
			size,
		);
		await finishMachinePrewarm(input.sessionId, { snapshotId, vmId });
	} catch (error) {
		if (error instanceof MachineChatMovedError) {
			// The chat's first turn went to EC2 while this copy was made; the
			// adapter already deleted the copy, so nothing is left to sweep.
			await finishMachinePrewarm(input.sessionId, { swept: true });
			return "started";
		}
		console.warn("A new chat's machine could not be copied ahead.", {
			message: error instanceof Error ? error.message.slice(0, 200) : "unknown",
		});
		await finishMachinePrewarm(input.sessionId, { failed: true });
	}
	return "started";
}

/** Deletes copies whose chat sent nothing in time; usage settles as for any deleted VM. */
export async function sweepUnusedChatMachines(
	machines: Pick<WorkspaceMachines, "destroy">,
) {
	for (const unused of await unusedMachinePrewarms()) {
		if (unused.vm_id) await machines.destroy(WorkspaceId(unused.vm_id));
		await finishMachinePrewarm(unused.session_id, { swept: true });
	}
}
