import { Effect } from "effect";
import { childTaskEventQueueText } from "../../domain/child-task-activity";
import { wakeMessageId } from "../../domain/pull-request-wake";
import {
	type CrewNote,
	type CrewRow,
	metadataOnlyCrewNote,
	parseCrewNote,
	parseCrewWaitingHint,
} from "../../domain/y-squared-crew";
import {
	parseScheduleCreate,
	parseSettingsPatch,
	scheduleInput,
} from "../../domain/y-squared-proactive";
import { agentSessionMetadataForOwner } from "../adapters/agent-sessions";
import { hasActiveApiTurn } from "../adapters/api-turns";
import { withBackgroundJobDispatcher } from "../adapters/background-job-dispatch";
import { readThreadProgress } from "../adapters/crew-facts";
import { withEc2Workspaces } from "../adapters/ec2-workspace/live";
import { readFreestyleApiKey } from "../adapters/freestyle/api-key";
import { createFreestyleWorkspaceMachines } from "../adapters/freestyle/workspace-machines";
import { chatPlacement } from "../adapters/local-devices";
import { poolQuery } from "../adapters/pg-transaction";
import {
	removePendingServerPeerMessage,
	serverPeerMessageAccepted,
	stageServerPeerMessage,
} from "../adapters/server-peer-inbox";
import { superAgentWakeTarget } from "../adapters/super-agents";
import type {
	YSquaredCrewClient,
	YSquaredScheduleResult,
} from "../adapters/y-squared-crew-client";
import { sendComposerMessage } from "../services/queued-user-messages";
import { deliverY2Wake } from "../services/y-wake-delivery";
import { yWakeGate } from "../services/y-wake-gate";
import { admitQueuedTurns, startBackgroundJob } from "./background-jobs";
import { runCrewAlarm } from "./crew-alarm";
import { inEdgeScope } from "./edge-database-scope";
import type { EdgeExecutorEnvironment } from "./environment";
import { crewRead, crewTransaction } from "./y-squared-crew-pg";

/**
 * The Super agent's crew without a Durable Object (it was one object per
 * project, billed for wall time): every operation is a short Postgres
 * transaction under the project's lock (y-squared-crew-pg.ts), and the old
 * alarm is the wake row's `alarm_at`, run by the request that set it when it
 * is due at once and by the edge's minute cron otherwise.
 */

/** A wake due within this long of now runs in the request that set it. */
const RUN_NOW_WITHIN_MS = 1_000;
/** The cron's run keeps looking again (a held wake rechecks every 5 s) for this long. */
const CRON_LOOP_MS = 25_000;

/**
 * Whether the thread's chat is local for privacy (on a computer, or once ran
 * a turn there). A failed read says yes: the words stay out rather than leak.
 */
async function chatIsLocal(note: CrewNote): Promise<boolean> {
	try {
		const { rows } = await poolQuery(
			`select 1 from agent_session s where s.id::text=$1 and s.user_id=$2
			 and (s.execution_place='device'
			   or exists(select 1 from api_turn d where d.session_id=s.id and d.executor='device'))`,
			[note.sessionId, note.userId],
		);
		return rows.length > 0;
	} catch (error) {
		console.warn(
			"Crew could not tell whether a thread is local; sending its state only.",
			{
				message: error instanceof Error ? error.message.slice(0, 200) : "?",
			},
		);
		return true;
	}
}

/**
 * The Y² of the computer a local thread runs on (its own crew: the crew of a
 * computer's Y² is keyed by that Y²'s chat id, which no project id can equal).
 * Null for a cloud thread, a computer with no Y², or a failed read (the words
 * then stay out of every crew but the cloud's metadata-only one).
 */
async function computerYSquaredFor(
	userId: string,
	sessionId: string,
): Promise<string | null> {
	try {
		const { rows } = await poolQuery(
			`select y.id::text as y2 from agent_session s
			 join agent_session y on y.user_id=s.user_id and y.project_id=s.project_id
			   and y.chat_role='y2' and y.archived_at is null
			   and y.execution_place='device' and y.device_id=s.device_id
			 where s.id::text=$1 and s.user_id=$2 and s.chat_role is null
			   and s.execution_place='device' and s.device_id is not null`,
			[sessionId, userId],
		);
		return rows[0] ? String(rows[0].y2) : null;
	} catch {
		return null;
	}
}

/** A thread's turn started or settled (from its chat object). */
export async function noteCrewThread(
	env: EdgeExecutorEnvironment,
	raw: unknown,
) {
	const parsed = parseCrewNote(raw);
	if (!parsed) return;
	await inEdgeScope(env, async () => {
		const deliver = async (note: CrewNote, quiet = false) => {
			const { alarmAt } = await crewTransaction(note.projectId, (crew) =>
				crew.noteThread(note, Date.now(), { quiet }),
			);
			if (alarmAt !== null && alarmAt <= Date.now() + RUN_NOW_WITHIN_MS)
				await runCrewDue(env, note.projectId, 0);
		};
		// The project's cloud Y² is a cloud model: a local chat reaches it as
		// title and state only.
		const local = await chatIsLocal(parsed);
		// A cloud thread an added Super agent started wakes that agent (its own
		// crew, keyed by its chat id); the project's crew keeps the row for
		// every agent's listing but wakes no one (src/domain/super-agents.ts).
		const owner = local
			? null
			: await superAgentWakeTarget(parsed.userId, parsed.sessionId).catch(
					() => null,
				);
		if (owner && owner !== parsed.sessionId) {
			await deliver(parsed, true);
			await deliver({ ...parsed, projectId: owner, ySquaredId: owner });
			return;
		}
		await deliver(local ? metadataOnlyCrewNote(parsed) : parsed);
		// A thread on a computer also reaches that computer's Y² (a local
		// model, on that computer) in full, and wakes it.
		if (!local) return;
		const computer = await computerYSquaredFor(parsed.userId, parsed.sessionId);
		if (computer && computer !== parsed.sessionId)
			await deliver({ ...parsed, projectId: computer, ySquaredId: computer });
	});
}

/** One project's crew as Y²'s tools and the settings call it. */
export function crewClientFor(
	env: EdgeExecutorEnvironment,
	projectId: string,
): YSquaredCrewClient {
	return {
		list: () =>
			inEdgeScope(env, () => crewRead(projectId, (crew) => crew.list())),
		thread: (sessionId) =>
			inEdgeScope(env, () =>
				crewRead(projectId, (crew) => crew.thread(sessionId)),
			),
		reconcile: (rows: readonly CrewRow[]) =>
			inEdgeScope(env, async () => {
				await crewTransaction(projectId, (crew) => crew.reconcile(rows));
			}),
		noteWaiting: (hint) =>
			inEdgeScope(env, async () => {
				const parsed = parseCrewWaitingHint(hint);
				if (!parsed) return;
				// A thread an added Super agent started asks that agent.
				const owner = await superAgentWakeTarget(
					parsed.userId,
					parsed.sessionId,
				).catch(() => null);
				await crewTransaction(owner ?? projectId, (crew) =>
					crew.noteWaiting(
						owner ? { ...parsed, projectId: owner, ySquaredId: owner } : parsed,
						Date.now(),
					),
				);
				// A thread on a computer asks that computer's Y² too.
				const computer = await computerYSquaredFor(
					parsed.userId,
					parsed.sessionId,
				);
				if (computer && computer !== projectId)
					await crewTransaction(computer, (crew) =>
						crew.noteWaiting(
							{ ...parsed, projectId: computer, ySquaredId: computer },
							Date.now(),
						),
					);
			}),
		noteY2Sent: (sessionId) =>
			inEdgeScope(env, async () => {
				await crewTransaction(projectId, (crew) =>
					crew.noteY2Sent(
						typeof sessionId === "string" ? sessionId.slice(0, 64) : null,
						Date.now(),
					),
				);
			}),
		schedule: (raw, target) =>
			inEdgeScope(env, () => scheduleFor(projectId, raw, target)),
		proactive: () =>
			inEdgeScope(env, () =>
				crewRead(projectId, (crew) => crew.proactiveStatus(Date.now())),
			),
		saveSettings: (patch) =>
			inEdgeScope(env, () =>
				crewTransaction(projectId, async (crew) => {
					const { settings } = await crew.saveSettings(
						parseSettingsPatch(patch),
						Date.now(),
					);
					return settings;
				}),
			),
		cancelSchedule: (id) =>
			inEdgeScope(env, () =>
				crewTransaction(projectId, (crew) =>
					crew.cancelSchedule(String(id).slice(0, 64)),
				),
			),
	};
}

/** Y²'s `schedule` tool: create, list or cancel. */
async function scheduleFor(
	projectId: string,
	raw: unknown,
	target: { userId: string; ySquaredId: string },
): Promise<YSquaredScheduleResult> {
	const parsed = scheduleInput.safeParse(raw);
	if (!parsed.success)
		return { ok: false, error: "That schedule request is not valid." };
	const input = parsed.data;
	const now = Date.now();
	if (input.action === "list")
		return {
			ok: true,
			action: "list",
			schedules: await crewRead(projectId, (crew) => crew.schedules()),
		};
	if (input.action === "cancel") {
		if (!input.id)
			return { ok: false, error: "Cancel needs the schedule's id." };
		const id = input.id;
		return {
			ok: true,
			action: "cancel",
			cancelled: await crewTransaction(projectId, (crew) =>
				crew.cancelSchedule(id),
			),
		};
	}
	return crewTransaction(projectId, async (crew) => {
		const saved = (await crew.settings()).timezone;
		const draft = parseScheduleCreate(input, { now, timezone: saved });
		if (!draft.ok) return draft;
		const created = await crew.createSchedule(draft.draft, target, now);
		if (!created.ok) return created;
		return {
			ok: true as const,
			action: "create" as const,
			schedule: created.schedule,
			usedUtcFallback: !saved && !input.timezone,
		};
	});
}

/**
 * Runs the project's crew when its alarm is due: sends Y² its wake. Safe to
 * call from anywhere and any number of times: only the run that finds the
 * alarm set and due takes the wake (under the project's lock). With a
 * `loopMs`, a wake that must be looked at again soon (Y² mid-turn) is looked
 * at again in this same invocation, until that long has passed.
 */
export async function runCrewDue(
	env: EdgeExecutorEnvironment,
	projectId: string,
	loopMs: number,
) {
	const deadline = Date.now() + loopMs;
	for (;;) {
		let next: number | null = null;
		const now = Date.now();
		await runCrewAlarm({
			tx: (run) => crewTransaction(projectId, run),
			requireDue: true,
			now,
			enqueue: (target, at, body, options) =>
				enqueueWake(env, target, at, body, options),
			setAlarm: async (at) => {
				next = at;
			},
			log: (line) => console.log(line),
			// Before "it may be stuck": what the threads' turns really did.
			progress: (userId, sessionIds) => readThreadProgress(userId, sessionIds),
		});
		const again: number | null = next;
		if (again === null || again > deadline) return;
		await new Promise((resolve) =>
			setTimeout(resolve, Math.max(0, again - Date.now())),
		);
	}
}

/** The edge's minute cron: runs every crew whose alarm is due (a retry, a heartbeat, a schedule). */
export async function runDueCrews(env: EdgeExecutorEnvironment) {
	await inEdgeScope(env, async () => {
		const due = await poolQuery(
			"select project_id from ysq_wake_state where alarm_at is not null and alarm_at <= $1 order by alarm_at limit 25",
			[Date.now()],
		);
		const results = await Promise.allSettled(
			due.rows.map((row) =>
				runCrewDue(env, String(row.project_id), CRON_LOOP_MS),
			),
		);
		for (const result of results)
			if (result.status === "rejected")
				console.warn("A crew could not run its due wake.", {
					message:
						result.reason instanceof Error
							? result.reason.message.slice(0, 200)
							: "?",
				});
	});
}

/** One wake into Y²: a turn when idle, a steer into the running turn, or held (see deliverY2Wake). */
function enqueueWake(
	env: EdgeExecutorEnvironment,
	target: { userId: string; sessionId: string },
	at: number,
	body: string,
	options?: { readonly queueBehind?: boolean },
) {
	// The send's wake (and any job it starts) needs the edge's binding: this run
	// has none of its own, so its turn waited for the minute's admission sweep.
	// The admission runs here, in this run's own database scope; no chat is
	// asked to start a turn from inside itself.
	return withBackgroundJobDispatcher(
		async (job) => {
			if (job.kind === "model-admission") await admitQueuedTurns(env);
			else await startBackgroundJob(env, job);
		},
		() => sendWake(target, at, body, options),
	);
}

async function sendWake(
	target: { userId: string; sessionId: string },
	at: number,
	body: string,
	options?: { readonly queueBehind?: boolean },
) {
	const chat = await agentSessionMetadataForOwner(
		target.userId,
		target.sessionId,
	);
	if (!chat) return false;
	// Y² placed on a computer: its wakes are turns queued to that computer.
	const onComputer =
		(await chatPlacement(target.userId, target.sessionId).catch(() => null))
			?.place === "device";
	return deliverY2Wake(
		{
			// Dormant until the person has a connected model that can run
			// Y² (their own plan or key): no turn, no error, no cost.
			gate: (c) =>
				yWakeGate({
					userId: target.userId,
					harnessId: c.harness === "codex" ? "codex" : "api",
					listedModelId: c.listedModelId ?? null,
					onComputer,
				}),
			busy: async (c) =>
				c.turnStatus === "running" ||
				hasActiveApiTurn(target.userId, target.sessionId),
			stage: (id, message) =>
				stageServerPeerMessage(target.sessionId, id, message),
			accepted: (id) => serverPeerMessageAccepted(target.sessionId, id),
			unstage: (id) => removePendingServerPeerMessage(target.sessionId, id),
			send: (gate) =>
				Effect.runPromise(
					sendComposerMessage(
						withEc2Workspaces(
							createFreestyleWorkspaceMachines(
								Effect.runSync(readFreestyleApiKey()),
							),
						),
						{
							userId: target.userId,
							projectId: chat.projectId,
							sessionId: chat.id,
							harnessId: gate.harnessId,
							createNew: false,
						},
						{
							text: `${childTaskEventQueueText(`y2:${at}`)}\n${body}`,
							sentBy: "wake",
							modelId: gate.modelId,
							idempotencyKey: wakeMessageId(`y2:${target.sessionId}:${at}`),
						},
					),
				).then(() => undefined),
		},
		{ target, at, body, chat, queueBehind: options?.queueBehind },
	);
}
