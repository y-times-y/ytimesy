import { Effect } from "effect";
import { childTaskEventQueueText } from "#/domain/child-task-activity";
import {
	HELPER_WAIT_ENDED,
	helperMayWake,
	helperWaitingText,
	helperWaitsFor,
	helperWasStopped,
} from "#/domain/helper-wait";
import { wakeMessageId } from "#/domain/pull-request-wake";
import type { SessionItem } from "#/domain/session-item";
import {
	type AgentSessionRecord,
	agentSessionMetadataForOwner,
} from "../adapters/agent-sessions";
import {
	finishWaitingHelper,
	helperWakes,
	parkHelper,
	strandedHelpers,
} from "../adapters/helper-waits";
import { backgroundCommandMaxSeconds } from "./api-command-scope";
import { sendComposerMessage } from "./queued-user-messages";
import type { WorkspaceMachines } from "./workspace-machines";

/**
 * Cloud helpers that wait to be woken (src/domain/helper-wait.ts). A completed
 * turn of such a helper is no report: it is parked, and its lead hears from it
 * when it waits for nothing more.
 */

type Helper = Pick<
	AgentSessionRecord,
	"id" | "userId" | "agentRole" | "agentBudget" | "taskState"
>;

/**
 * Parks a helper whose turn completed while it still waits; true when it did,
 * and nothing may be reported then. Asked before a report is written: a
 * writer's report moves its patch and removes its worktree.
 */
export async function parkedInsteadOfReported(
	helper: Helper,
	items: readonly SessionItem[],
	now = Date.now(),
): Promise<boolean> {
	if (!helperMayWake(helper)) return false;
	// Read now: its lead may have stopped it while the turn ran.
	const current =
		(await agentSessionMetadataForOwner(helper.userId, helper.id)) ?? helper;
	const waits = helperWaitsFor({
		wakes: await helperWakes(helper.userId, helper.id),
		items,
		toldToStop: helperWasStopped(current),
		now,
		commandMaxSeconds: backgroundCommandMaxSeconds(),
	});
	return waits.length > 0 && parkHelper(helper.id, helperWaitingText(waits));
}

async function tellWaitsEnded(
	machines: WorkspaceMachines,
	helper: Pick<Helper, "id" | "userId">,
) {
	const session = await agentSessionMetadataForOwner(helper.userId, helper.id);
	if (!session?.listedModelId) throw new Error("The helper has no model.");
	// The same helper parked at the same moment is told once, however often this runs.
	const key = `helper-wait-ended:${session.id}:${session.updatedAt}`;
	await Effect.runPromise(
		sendComposerMessage(
			machines,
			{
				userId: session.userId,
				projectId: session.projectId,
				sessionId: session.id,
				harnessId: session.harness,
				createNew: false,
			},
			{
				text: `${childTaskEventQueueText(key)}\n${HELPER_WAIT_ENDED}`,
				sentBy: "wake",
				modelId: session.listedModelId,
				idempotencyKey: wakeMessageId(key),
			},
		),
	);
}

/**
 * A waiting helper that nothing wakes any more finishes with what it has, so
 * its lead always gets a report. One that cannot be told is finished here, and
 * its last words are reported for it (subagent-turn-recovery.ts).
 */
export async function releaseStrandedHelpers(machines: WorkspaceMachines) {
	for (const stranded of await strandedHelpers()) {
		try {
			await tellWaitsEnded(machines, stranded);
		} catch (error) {
			console.warn("A waiting helper could not be told that its waits ended.", {
				sessionId: stranded.id,
				error: error instanceof Error ? error.name : "unknown",
			});
			await finishWaitingHelper(stranded.id);
		}
	}
}
