import type { ModelMessage } from "ai";
import { WorkspaceId } from "#/domain/ids";
import { posixShellCommand } from "#/domain/posix-command";
import type { SessionItem } from "#/domain/session-item";
import { isSideChat } from "#/domain/side-chat";
import { apiTurnSettings } from "../../domain/api-turn-settings";
import { recordCloudProjectReport } from "../services/project-knowledge";
import { machinesForAgentSession } from "../services/session-workspace-machines";
import type { TurnGitRuntime } from "../services/turn-publication";
import type { WorkspaceMachines } from "../services/workspace-machines";
import { startAfterResponse } from "./after-response";
import {
	type AgentSessionRecord,
	agentSessionMetadataForOwner,
} from "./agent-sessions";
import { releaseHeldAgentTaskEvents } from "./agent-task-events";
import {
	type ApiTurn,
	otherRunningTurnOnMachine,
	replaceSettledTurnItem,
} from "./api-turns";
import { withSuggestionWish } from "./suggestion-wish";

/**
 * Work the Durable Object's turn does inside `runApiTurn` that needs the
 * Freestyle account key or GitHub credentials, done by the EDGE for a box's
 * turn (docs/turn-runner-boxes.md, "Whole turn on a box"). Composition only:
 * the same functions `runApiTurn` calls, over the edge's account machines.
 * There is no separate Durable Object step-end for this in the code today
 * (commit, push and the pull request all run inside `runApiTurn`), so the
 * edge's port handlers and `finalize` are the hand-back point.
 */

/** The git runtime `runApiTurn` builds over a workspace's machines. */
export function gitRuntimeOverMachines(
	machines: WorkspaceMachines,
): TurnGitRuntime {
	return {
		exec: (providerRef, argv, _env, timeout) =>
			machines.exec(WorkspaceId(providerRef), posixShellCommand(argv), timeout),
		writeTextFile: (providerRef, path, contents) =>
			machines.writeTextFile(WorkspaceId(providerRef), path, contents),
		readTextFile: (providerRef, path) =>
			machines.readTextFile(WorkspaceId(providerRef), path),
	};
}

/** The chat as `runApiTurn` sees its owner, with the machine its turn ran on. */
export async function ownerOf(turn: Pick<ApiTurn, "user_id" | "session_id">) {
	const owner = await agentSessionMetadataForOwner(
		turn.user_id,
		turn.session_id,
	);
	// The transcript is not read here: commit and publish take the turn's items.
	return owner ? { ...owner, items: [] as unknown } : null;
}

type Settled = "completed" | "failed" | "cancelled";

/**
 * After a box's turn settled (the edge's `finalize`): the push and pull
 * request of changes the edge committed, then, for a completed turn, the
 * cloud project report, held helper reports and the chat's next queued
 * message, and last the turn-end pause of the chat's machine (here, not
 * through the box's pause route: that one needs the turn's lease, gone once
 * it settled). Every step is best effort, as it is at the end of `runApiTurn`
 * (each one there swallows its own failure).
 */
export async function afterBoxTurnSettled(
	turn: ApiTurn,
	input: {
		readonly state: Settled;
		readonly items: readonly SessionItem[];
		readonly messages?: readonly ModelMessage[];
		readonly publish: boolean;
	},
	deps: { readonly machines: () => WorkspaceMachines },
) {
	const work = async () => {
		const owner = await ownerOf(turn);
		if (!owner) return;
		const run = async (label: string, step: () => Promise<unknown>) => {
			try {
				await step();
			} catch (error) {
				console.warn("A box turn's post-settle step failed.", {
					label,
					message: error instanceof Error ? error.message.slice(0, 200) : "?",
				});
			}
		};
		// The memory clone's token: released (scrubbed from the chat's VM and
		// revoked) however the turn ended; the box's own release came after
		// its lease and was refused.
		await run("memory-release", async () => {
			if (owner.parentSessionId) return;
			const { memoryPort } = await import("./turn-box-memory-port");
			await memoryPort(
				turn,
				{ op: "releaseVm", vm: owner.providerRef ?? null, scrub: true },
				{ machines: deps.machines },
			);
		});
		// The step's git proxy token, likewise.
		await run("machine-git-release", async () => {
			const { machineGitPort } = await import("./turn-box-machine-git-port");
			await machineGitPort(
				turn,
				{ op: "releaseVm", vm: owner.providerRef ?? null },
				{ machines: deps.machines },
			);
		});
		if (input.publish)
			await run("publish", () =>
				publishCommitted(turn, owner, input.items, deps),
			);
		// A helper's report to its parent (runApiTurn writes it after
		// finalize, where a box's port calls are no longer lease-checked).
		await run("helper-report", async () => {
			if (!owner.parentSessionId) return;
			const { settleHelperReport } = await import("./turn-box-helper-port");
			await settleHelperReport(turn, owner, input, {
				machines: deps.machines,
				// Harness variant y=on (or a Y project): a writer under the root
				// has its patch applied to the thread's checkout.
				applyToThread: async () => {
					const { harnessVariantForUser } = await import("./dev-eval-users");
					if ((await harnessVariantForUser(turn.user_id)).y === "on")
						return true;
					if (!owner.projectId) return false;
					const { projectYMode } = await import("./y-mode");
					return Boolean(
						(await projectYMode(turn.user_id, owner.projectId))?.enabled,
					);
				},
			});
		});
		if (input.state !== "completed") return;
		// The memory save hook (runApiTurn's memory.afterTurn): after finalize
		// the box's own port calls are no longer lease-checked, so it is here.
		await run("memory", async () => {
			if (owner.parentSessionId) return;
			const { harnessVariantForUser } = await import("./dev-eval-users");
			const variant = await harnessVariantForUser(turn.user_id);
			const { memoryPort } = await import("./turn-box-memory-port");
			await memoryPort(
				turn,
				{
					op: "afterTurn",
					wording: variant.memoryWording,
					writer: variant.memoryWriter,
				},
				{ machines: deps.machines },
			);
		});
		await run("report", () =>
			recordCloudProjectReport(owner, turn.id, input.items),
		);
		await run("held", async () => {
			if (owner.parentSessionId) return;
			if (await releaseHeldAgentTaskEvents(owner.id))
				await (await import("../jobs/queue")).enqueueAgentTaskEvent();
		});
		let nextTurnStarted = false;
		await run("queued", async () => {
			const { startQueuedUserTurn } = await import(
				"../services/queued-user-messages"
			);
			nextTurnStarted = await withSuggestionWish(
				apiTurnSettings(turn.settings).suggest === true,
				() =>
					startQueuedUserTurn(
						machinesForAgentSession(deps.machines(), owner),
						turn.user_id,
						turn.session_id,
					),
			);
		});
		await run("pause", async () => {
			// A helper's own machine (a fork) has its short idle pause; one it
			// shares is its parent's, whose turn is running.
			if (owner.parentSessionId || !owner.providerRef) return;
			const { pauseVmAtWorkEnd } = await import("../services/thinking-pause");
			await pauseVmAtWorkEnd({
				vm: WorkspaceId(owner.providerRef),
				machines: deps.machines(),
				otherTurnOnMachine: (vm) =>
					otherRunningTurnOnMachine(turn.user_id, turn.id, vm),
				nextTurnStarted,
				trigger: "turn_end",
			});
		});
	};
	// The response goes out first where the platform allows it.
	if (!startAfterResponse(work)) await work();
}

/**
 * After a computer's turn settled (a local chat, docs/local-execution.md):
 * nothing is pushed or reported to the cloud project from here (the work is
 * on the computer), but the chat goes on as in the cloud. A helper's report,
 * made on the computer, is filed for its lead and wakes it; a lead's held
 * helper reports are released; the chat's next queued message starts.
 */
export async function afterDeviceTurnSettled(
	turn: ApiTurn,
	input: {
		readonly state: Settled;
		readonly report?: {
			readonly summary: string;
			readonly eventType: "completed" | "failed";
		};
	},
	deps: { readonly machines?: () => WorkspaceMachines } = {},
) {
	const work = async () => {
		const owner = await ownerOf(turn);
		if (!owner) return;
		const run = async (label: string, step: () => Promise<unknown>) => {
			try {
				await step();
			} catch (error) {
				console.warn("A computer's turn's post-settle step failed.", {
					label,
					message: error instanceof Error ? error.message.slice(0, 200) : "?",
				});
			}
		};
		const { enqueueAgentTaskEvent } = await import("../jobs/queue");
		await run("report", async () => {
			const report = input.report;
			// A side chat is a conversation of its own, not a helper: no report.
			if (!report || !owner.parentSessionId || isSideChat(owner)) return;
			// Filed only in the state the turn settled in (a stop that raced the
			// end is no report).
			if (report.eventType !== input.state) return;
			const { saveAgentTaskResultAndEvent } = await import(
				"./agent-task-events"
			);
			const eventId = await saveAgentTaskResultAndEvent({
				sessionId: turn.session_id,
				turnId: turn.id,
				eventType: report.eventType,
				summary: report.summary,
			});
			if (eventId) await enqueueAgentTaskEvent(eventId);
		});
		await run("held", async () => {
			if (owner.parentSessionId) return;
			if (await releaseHeldAgentTaskEvents(owner.id))
				await enqueueAgentTaskEvent();
		});
		const machines = deps.machines;
		if (machines)
			await run("queued", async () => {
				const { startQueuedUserTurn } = await import(
					"../services/queued-user-messages"
				);
				await withSuggestionWish(
					apiTurnSettings(turn.settings).suggest === true,
					() =>
						startQueuedUserTurn(
							machinesForAgentSession(machines(), owner),
							turn.user_id,
							turn.session_id,
						),
				);
			});
	};
	if (!startAfterResponse(work)) await work();
}

/** Commits again (an empty commit is skipped) to get this turn's publish, then pushes and opens the pull request. */
async function publishCommitted(
	turn: ApiTurn,
	owner: AgentSessionRecord,
	items: readonly SessionItem[],
	deps: { readonly machines: () => WorkspaceMachines },
) {
	const { commitSessionTurn } = await import("../services/turn-commit");
	const { finishPullRequestHandoff } = await import("../jobs/api-turn");
	const committed = await commitSessionTurn(
		owner,
		items,
		gitRuntimeOverMachines(deps.machines()),
	);
	if (committed?.publish)
		await finishPullRequestHandoff(
			turn,
			committed.publish,
			replaceSettledTurnItem,
		);
}
