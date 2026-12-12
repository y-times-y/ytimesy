import { Y_SQUARED_THREAD_LIMIT } from "../../domain/y-squared";
import {
	CREW_BUSY_HOLD_MAX_MS,
	CREW_BUSY_RECHECK_MS,
	CREW_EVENT_LIMIT,
	CREW_REPLY_LIMIT,
	CREW_REQUEST_LIMIT,
	CREW_RETENTION_MS,
	CREW_STARTED_WAKE_EVERY_MS,
	CREW_WAITING_HINT_TTL_MS,
	CREW_WAKE_RETRIES,
	CREW_Y2_SENT_TTL_MS,
	type CrewNote,
	type CrewRow,
	type CrewState,
	type CrewWaitingHint,
	type CrewWakeEvent,
	crewNoteMatters,
	crewTitle,
	crewWakeBody,
	crewWakeDelayMs,
	crewWakeDueAt,
	decideWake,
	heartbeatDueAt,
	type WakeState,
	wakeRetryDelayMs,
} from "../../domain/y-squared-crew";
import { PERSON_MESSAGE_KEEP } from "../../domain/y-squared-duplicate";
import {
	decideProactive,
	nextDueAt,
	nextTypicalWorkMs,
	proactiveWakeLines,
	type ScheduleDraft,
	type ScheduleSpec,
	type ScheduleStatus,
	type ScheduleView,
	type StallRow,
	type StallSignal,
	stallAfterMs,
	stallClockFrom,
	stallDueAt,
	stallSignals,
	Y_SQUARED_DAY_MS,
	Y_SQUARED_ONCE_MISSED_AFTER_MS,
	Y_SQUARED_PROACTIVE_WAKES_PER_DAY,
	Y_SQUARED_SCHEDULE_KEEP_MS,
	Y_SQUARED_SCHEDULE_LIMIT,
	type YSquaredSettings,
} from "../../domain/y-squared-proactive";
import {
	type PgQuery,
	poolQuery,
	withKeyedTransaction,
} from "../adapters/pg-transaction";

type Binding = string | number | boolean | null;
/**
 * One project's statements: `:p` is the project id, `?` the next binding.
 * Rows come back as plain objects (counts are cast to integers in the query).
 */
export type CrewSql = <T extends Record<string, unknown>>(
	query: string,
	...bindings: Binding[]
) => Promise<T[]>;

/** Binds a connection's query to one project (`:p` becomes `$1`, each `?` the next). */
export function bindCrewSql(query: PgQuery, projectId: string): CrewSql {
	return async <T extends Record<string, unknown>>(
		text: string,
		...bindings: Binding[]
	) => {
		let index = 1;
		const numbered = text
			.replace(/:p\b/g, "$1")
			.replace(/\?/g, () => `$${++index}`);
		const result = await query(numbered, [projectId, ...bindings]);
		return result.rows as T[];
	};
}

type WakeRow = {
	pending: number;
	last_wake_at: number;
	wakes_this_hour: number;
	hour_start: number;
	alarm_at: number | null;
	user_id: string | null;
	y2_session_id: string | null;
	reconciled: number;
	pruned_at: number;
	pending_due_at: number | null;
	last_heartbeat_at: number;
	wake_failures: number;
	proactive_day_start: number;
	proactive_today: number;
	proactive_hold_until: number;
	stall_nudges: number;
	model_choice: number;
	timezone: string | null;
};

/** What a project with no row yet reads as. */
const NEW_WAKE: WakeRow = {
	pending: 0,
	last_wake_at: 0,
	wakes_this_hour: 0,
	hour_start: 0,
	alarm_at: null,
	user_id: null,
	y2_session_id: null,
	reconciled: 0,
	pruned_at: 0,
	pending_due_at: null,
	last_heartbeat_at: 0,
	wake_failures: 0,
	proactive_day_start: 0,
	proactive_today: 0,
	proactive_hold_until: 0,
	stall_nudges: 1,
	model_choice: 1,
	timezone: null,
};

type ScheduleRow = {
	id: string;
	prompt: string;
	spec: string;
	tz: string;
	status: string;
	next_due_at: number | null;
	last_run_at: number | null;
};

/** What one wake carries beyond its events: due schedules and stall signals, consumed once it was enqueued. */
export type DeliveredProactive = {
	readonly scheduleIds: readonly string[];
	readonly signals: readonly StallSignal[];
};
const NO_PROACTIVE: DeliveredProactive = { scheduleIds: [], signals: [] };

const PRUNE_EVERY_MS = 24 * 60 * 60 * 1000;

/**
 * One project's crew, in Postgres: a row per thread (rewritten in place, never
 * one row per turn) and the wake bookkeeping. A write runs inside
 * `crewTransaction`, which holds the project's lock, so these methods behave
 * as the single-threaded Durable Object did. All time comes in as an argument
 * so the debounce and the hourly cap test with a fake clock.
 */
export class YSquaredCrewStore {
	constructor(private readonly sql: CrewSql) {}

	/** Makes the project's wake row (a write holds the lock first). */
	async ensure() {
		await this.sql(
			"insert into ysq_wake_state(project_id) values(:p) on conflict do nothing",
		);
	}

	private async wakeRow(): Promise<WakeRow> {
		const row = (
			await this.sql<WakeRow>(
				"select * from ysq_wake_state where project_id=:p",
			)
		)[0];
		return row ?? NEW_WAKE;
	}

	async wakeState(): Promise<WakeState> {
		const row = await this.wakeRow();
		return {
			pending: row.pending === 1,
			lastWakeAt: row.last_wake_at,
			wakesThisHour: row.wakes_this_hour,
			hourStart: row.hour_start,
			alarmAt: row.alarm_at,
		};
	}

	/** The time the crew next needs to run, null when nothing is armed. */
	async alarmAt(): Promise<number | null> {
		return (await this.wakeRow()).alarm_at;
	}

	private async saveWake(state: WakeState) {
		await this.sql(
			`update ysq_wake_state set pending=?,last_wake_at=?,wakes_this_hour=?,
			 hour_start=?,alarm_at=? where project_id=:p`,
			state.pending ? 1 : 0,
			state.lastWakeAt,
			state.wakesThisHour,
			state.hourStart,
			state.alarmAt,
		);
	}

	private async setWake(set: string, ...bindings: Binding[]) {
		await this.sql(
			`update ysq_wake_state set ${set} where project_id=:p`,
			...bindings,
		);
	}

	/** Who an alarm's wake goes to. */
	async target() {
		const row = await this.wakeRow();
		return row.user_id && row.y2_session_id
			? { userId: row.user_id, sessionId: row.y2_session_id }
			: null;
	}

	/**
	 * A settle note that lost what the thread waits on (the chat object's
	 * transcript copy was empty) takes it from the hint sent when the card was
	 * written. Any other note for the thread retires the hint (a new turn or
	 * a failure means the card no longer holds), so it never outlives its turn.
	 */
	private async withWaitingHint(note: CrewNote, now: number) {
		const hint = (
			await this.sql<{ waiting_on: string; at: number }>(
				"select waiting_on,at from ysq_waiting_hint where project_id=:p and session_id=?",
				note.sessionId,
			)
		)[0];
		if (!hint) return note;
		await this.sql(
			"delete from ysq_waiting_hint where project_id=:p and session_id=?",
			note.sessionId,
		);
		if (
			note.state === "finished" &&
			!note.waitingOn &&
			now - hint.at <= CREW_WAITING_HINT_TTL_MS
		)
			return { ...note, state: "waiting" as const, waitingOn: hint.waiting_on };
		return note;
	}

	/**
	 * A thread's turn ended on a card for the person. Kept for its settle note
	 * when that is still to come (the row says working or is unknown); a row
	 * the settle note already wrote as finished becomes waiting now. Y²'s own
	 * chat is never recorded.
	 */
	async noteWaiting(
		hint: CrewWaitingHint,
		now: number,
	): Promise<{ alarmAt: number | null }> {
		if (hint.ySquaredId && hint.sessionId === hint.ySquaredId)
			return { alarmAt: null };
		const existing = (
			await this.sql<{
				title: string;
				state: string;
				waiting_on: string | null;
				pr_url: string | null;
				last_reply: string | null;
				last_request: string | null;
				updated_at: number;
			}>(
				"select title,state,waiting_on,pr_url,last_reply,last_request,updated_at from ysq_crew where project_id=:p and session_id=?",
				hint.sessionId,
			)
		)[0];
		// Already settled as finished within the hint's life: upgrade it now.
		if (
			existing?.state === "finished" &&
			!existing.waiting_on &&
			now - existing.updated_at <= CREW_WAITING_HINT_TTL_MS
		)
			return this.noteThread(
				{
					sessionId: hint.sessionId,
					title: existing.title,
					state: "waiting",
					waitingOn: hint.waitingOn,
					prUrl: existing.pr_url,
					lastReply: existing.last_reply,
					lastRequest: existing.last_request,
					userId: hint.userId,
					projectId: hint.projectId,
					ySquaredId: hint.ySquaredId,
				},
				now,
			);
		if (existing && existing.state !== "working") return { alarmAt: null };
		await this.sql(
			`insert into ysq_waiting_hint(project_id,session_id,waiting_on,at) values(:p,?,?,?)
			 on conflict(project_id,session_id) do update set waiting_on=excluded.waiting_on,at=excluded.at`,
			hint.sessionId,
			hint.waitingOn,
			now,
		);
		return { alarmAt: null };
	}

	/**
	 * Records one thread's state: one upsert, skipped entirely when nothing
	 * changed. Returns the time the crew now needs to run (null: none to set).
	 * Y²'s own chat is never recorded and never wakes.
	 */
	async noteThread(
		rawNote: CrewNote,
		now: number,
		/**
		 * Quiet: keep the row current and nothing else (no event, no wake). The
		 * project's crew hears a thread another Super agent started this way:
		 * every agent lists it, only its owner is woken (super-agents.ts).
		 */
		options: { readonly quiet?: boolean } = {},
	): Promise<{ alarmAt: number | null }> {
		if (rawNote.ySquaredId && rawNote.sessionId === rawNote.ySquaredId)
			return { alarmAt: null };
		const note = await this.withWaitingHint(rawNote, now);
		const existing = (
			await this.sql<{
				title: string;
				state: string;
				waiting_on: string | null;
				pr_url: string | null;
				last_reply: string | null;
				last_request: string | null;
				start_wake_at: number;
				working_since: number | null;
				typical_work_ms: number;
			}>(
				"select title,state,waiting_on,pr_url,last_reply,last_request,start_wake_at,working_since,typical_work_ms from ysq_crew where project_id=:p and session_id=?",
				note.sessionId,
			)
		)[0];
		// A row never stays untitled while its note or its request names it.
		const title = existing?.title || note.title || crewTitle(note.lastRequest);
		const reply = note.lastReply?.slice(0, CREW_REPLY_LIMIT) ?? null;
		const request = note.lastRequest?.slice(0, CREW_REQUEST_LIMIT) || null;
		const unchanged =
			existing &&
			existing.state === note.state &&
			existing.waiting_on === note.waitingOn &&
			existing.pr_url === note.prUrl &&
			// A turn that showed a canvas is news even when its reply is the same.
			!note.canvas &&
			!note.ask &&
			// A working note carries no reply: keep the last one shown.
			(note.state === "working" || existing.last_reply === reply) &&
			// A start note may carry no request: keep the last one.
			(!request || existing.last_request === request) &&
			existing.title === title;
		if (!unchanged) {
			await this.sql(
				`insert into ysq_crew(project_id,session_id,title,state,waiting_on,pr_url,last_reply,updated_at,
				 created_at,last_request,last_active_at,working_since)
				 values(:p,?,?,?,?,?,?,?,?,?,?,?)
				 on conflict(project_id,session_id) do update set title=excluded.title,state=excluded.state,
				 waiting_on=excluded.waiting_on,pr_url=excluded.pr_url,
				 last_reply=coalesce(excluded.last_reply,ysq_crew.last_reply),
				 last_request=coalesce(excluded.last_request,ysq_crew.last_request),
				 updated_at=excluded.updated_at,last_active_at=excluded.last_active_at,
				 reminded_at=0,remind_n=0,
				 progress_at=case when excluded.state='working' and ysq_crew.state='working' then ysq_crew.progress_at else 0 end,
				 working_since=case when excluded.state='working'
				  then coalesce(case when ysq_crew.state='working' then ysq_crew.working_since end,excluded.working_since)
				  else null end`,
				note.sessionId,
				title,
				note.state,
				note.waitingOn,
				note.prUrl,
				note.state === "working" ? null : reply,
				now,
				now,
				request,
				now,
				note.state === "working" ? now : null,
			);
		}
		// A turn that just settled teaches the thread's usual duration.
		if (
			!unchanged &&
			existing?.state === "working" &&
			existing.working_since &&
			note.state !== "working"
		)
			await this.sql(
				"update ysq_crew set typical_work_ms=? where project_id=:p and session_id=?",
				nextTypicalWorkMs(
					existing.typical_work_ms,
					now - existing.working_since,
				),
				note.sessionId,
			);
		if (options.quiet) return { alarmAt: null };
		const wake = await this.wakeRow();
		const stale =
			wake.user_id !== note.userId ||
			wake.y2_session_id !== (note.ySquaredId ?? wake.y2_session_id);
		const hasY2 = Boolean(note.ySquaredId || wake.y2_session_id);
		// A turn that began with a message Y² did not send is the person's own:
		// Y² is told at its next wake, and woken for it at most every ten
		// minutes per thread. Its own sends were marked before they were made.
		let startedWake = false;
		if (note.state === "working" && existing?.state !== "working") {
			const byY2 = await this.takeY2Sent(note.sessionId, !existing, now);
			if (!byY2 && request) {
				if (!request.startsWith('From thread "'))
					await this.sql(
						"update ysq_crew set person_msg=?,person_msg_at=? where project_id=:p and session_id=?",
						request.slice(0, PERSON_MESSAGE_KEEP),
						now,
						note.sessionId,
					);
				startedWake =
					now - (existing?.start_wake_at ?? 0) >= CREW_STARTED_WAKE_EVERY_MS;
				await this.addEvent(
					{ kind: startedWake ? "started" : "direct", title, detail: request },
					note.sessionId,
					now,
				);
				if (startedWake)
					await this.sql(
						"update ysq_crew set start_wake_at=? where project_id=:p and session_id=?",
						now,
						note.sessionId,
					);
			}
		}
		const settled = !unchanged && crewNoteMatters(note.state);
		if (settled)
			await this.addEvent(
				{
					kind: note.state,
					title,
					detail:
						[
							note.state === "waiting"
								? note.waitingOn
								: note.prUrl
									? `pull request ${note.prUrl}`
									: null,
							// What it asks: the question and options, or the secrets' names.
							note.ask,
							// One line from titles and revisions the thread already held.
							note.canvas,
							// What the thread said (its result) or why it failed: Y² answers
							// from the line, so it needs fewer `thread` calls.
							note.state === "failed" && note.failure
								? `failure: ${note.failure}`
								: null,
							note.result ? `said: "${note.result}"` : null,
						]
							.filter(Boolean)
							.join("; ") || null,
				},
				note.sessionId,
				now,
			);
		const matters = settled || startedWake;
		if (stale || matters) {
			await this.setWake(
				"user_id=?,y2_session_id=coalesce(?,y2_session_id)",
				note.userId,
				note.ySquaredId,
			);
		}
		if (matters && hasY2) {
			const due = crewWakeDueAt(
				wake.last_wake_at,
				now,
				crewWakeDelayMs(settled ? note.state : "started"),
			);
			await this.setWake(
				"pending=1,pending_due_at=?",
				wake.pending === 1 && wake.pending_due_at !== null
					? Math.min(wake.pending_due_at, due)
					: due,
			);
		}
		const alarmAt = hasY2 ? await this.rearm(now) : null;
		if (now - wake.pruned_at >= PRUNE_EVERY_MS) await this.prune(now);
		return { alarmAt };
	}

	/** Remembers a change for the next wake's message (a thread's latest of each kind). */
	private async addEvent(event: CrewWakeEvent, sessionId: string, now: number) {
		await this.sql(
			"delete from ysq_wake_event where project_id=:p and session_id=? and kind=?",
			sessionId,
			event.kind,
		);
		await this.sql(
			"insert into ysq_wake_event(project_id,kind,session_id,title,detail,at) values(:p,?,?,?,?,?)",
			event.kind,
			sessionId,
			event.title,
			event.detail,
			now,
		);
		await this.sql(
			"delete from ysq_wake_event where project_id=:p and id <= (select max(id) from ysq_wake_event where project_id=:p) - ?",
			CREW_EVENT_LIMIT,
		);
	}

	/**
	 * Y² is about to send into a thread (an existing one by id, or a new one
	 * with null), so that thread's turn start is not taken for the person's.
	 * Made before the send, so it is always there when the start note comes.
	 */
	async noteY2Sent(sessionId: string | null, now: number) {
		// Y² speaking to the thread closes the person's earlier message.
		if (sessionId)
			await this.sql(
				"update ysq_crew set person_msg=null,person_msg_at=0 where project_id=:p and session_id=?",
				sessionId,
			);
		await this.sql(
			"insert into ysq_y2_sent(project_id,session_id,at) values(:p,?,?)",
			sessionId ?? "",
			now,
		);
		await this.sql(
			"delete from ysq_y2_sent where project_id=:p and at<?",
			now - CREW_Y2_SENT_TTL_MS,
		);
	}

	private async takeY2Sent(sessionId: string, isNew: boolean, now: number) {
		await this.sql(
			"delete from ysq_y2_sent where project_id=:p and at<?",
			now - CREW_Y2_SENT_TTL_MS,
		);
		const find = async (id: string) =>
			(
				await this.sql<{ id: number }>(
					"select id from ysq_y2_sent where project_id=:p and session_id=? order by id limit 1",
					id,
				)
			)[0];
		const mark =
			(await find(sessionId)) ?? (isNew ? await find("") : undefined);
		if (!mark) return false;
		await this.sql(
			"delete from ysq_y2_sent where project_id=:p and id=?",
			mark.id,
		);
		return true;
	}

	private async workingRows(now: number) {
		return (
			await this.sql<{ title: string; working_since: number }>(
				"select title,working_since from ysq_crew where project_id=:p and state='working' and working_since is not null order by working_since",
			)
		).filter((row) => row.working_since <= now);
	}

	private async heartbeatDue(now: number, wake: WakeRow) {
		return heartbeatDueAt({
			workingSince: (await this.workingRows(now)).map(
				(row) => row.working_since,
			),
			lastWakeAt: wake.last_wake_at,
			lastHeartbeatAt: wake.last_heartbeat_at,
			now,
		});
	}

	/**
	 * The one alarm: the pending wake's due time or the next heartbeat,
	 * whichever is sooner. Stored in the wake row; returns the time it was set
	 * for, null when none is needed (nothing pending, nothing working) or one
	 * as early is set.
	 */
	private async rearm(now: number, skipProactive = false) {
		const wake = await this.wakeRow();
		const due = [
			wake.pending === 1 ? wake.pending_due_at : null,
			await this.heartbeatDue(now, wake),
			...(skipProactive ? [] : await this.proactiveDueTimes(now, wake)),
		].filter((at): at is number => at !== null);
		if (!due.length) return null;
		const at = Math.min(...due);
		if (wake.alarm_at !== null && wake.alarm_at <= at) return null;
		await this.setWake("alarm_at=?", at);
		return at;
	}

	/** The alarm slot's proactive candidates: the earliest active schedule and the earliest stall signal (never before a failed send's hold). */
	private async proactiveDueTimes(now: number, wake: WakeRow) {
		const times: number[] = [];
		const schedule = (
			await this.sql<{ at: number | null }>(
				"select min(next_due_at) as at from ysq_schedule where project_id=:p and status='active'",
			)
		)[0]?.at;
		if (schedule !== null && schedule !== undefined) times.push(schedule);
		if (wake.stall_nudges === 1)
			for (const row of await this.stallRows()) {
				const at = stallDueAt(row, now);
				if (at !== null) times.push(at);
			}
		return times.map((at) => Math.max(at, wake.proactive_hold_until));
	}

	private async stallRows(): Promise<StallRow[]> {
		return (
			await this.sql<{
				session_id: string;
				title: string;
				state: string;
				working_since: number | null;
				updated_at: number;
				typical_work_ms: number;
				stall_nudged_for: number;
				reminded_at: number;
				remind_n: number;
				progress_at: number;
			}>(
				"select session_id,title,state,working_since,updated_at,typical_work_ms,stall_nudged_for,reminded_at,remind_n,progress_at from ysq_crew where project_id=:p and state in ('working','waiting','failed')",
			)
		).map((row) => ({
			sessionId: row.session_id,
			title: row.title,
			state: row.state as StallRow["state"],
			workingSince: row.working_since,
			updatedAt: row.updated_at,
			typicalWorkMs: row.typical_work_ms,
			stallNudgedFor: row.stall_nudged_for,
			remindedAt: row.reminded_at,
			remindCount: row.remind_n,
			progressAt: row.progress_at,
		}));
	}

	/**
	 * Working threads whose stall clock ran out, to check against their turns'
	 * real progress before Y² is told they may be stuck (stall signals came from
	 * the start note alone, so a long tool call or a Claude run on a box read as
	 * stuck). Rows past the 6-hour mark are included: those never get a signal,
	 * and the check settles the ones whose settle note was lost.
	 */
	async progressChecks(now: number, limit = 20): Promise<string[]> {
		if ((await this.wakeRow()).stall_nudges !== 1) return [];
		return (await this.stallRows())
			.filter(
				(row) =>
					row.state === "working" &&
					row.workingSince !== null &&
					row.stallNudgedFor !== row.workingSince &&
					now - stallClockFrom(row) >= stallAfterMs(row.typicalWorkMs),
			)
			.slice(0, limit)
			.map((row) => row.sessionId);
	}

	/**
	 * What the checked threads' turns really did. A running turn that renewed
	 * its lease or wrote progress moves its stall clock to then; one waiting
	 * in the queue is not stuck either. A thread with no queued or running
	 * turn lost its settle note: its row settles now (finished, or failed as
	 * the chat says) and Y² hears that instead of "it may be stuck". A thread
	 * that no longer exists is dropped. Runs at the alarm, before `takeWake`,
	 * which then decides the signals and the next alarm from these rows.
	 */
	async applyProgress(
		checked: readonly string[],
		facts: readonly {
			readonly sessionId: string;
			readonly active: boolean;
			readonly queued: boolean;
			readonly progressAt: number | null;
			readonly turnStatus: string | null;
		}[],
		now: number,
	): Promise<void> {
		const bySession = new Map(facts.map((fact) => [fact.sessionId, fact]));
		const wake = await this.wakeRow();
		for (const sessionId of checked) {
			const fact = bySession.get(sessionId);
			if (!fact) {
				await this.sql(
					"delete from ysq_crew where project_id=:p and session_id=?",
					sessionId,
				);
				continue;
			}
			// Running (or a turn this crew cannot see, such as a chat the
			// Postgres row still calls running): progress, or now while queued.
			if (fact.active || fact.turnStatus === "running") {
				const at =
					fact.queued || fact.progressAt === null
						? now
						: Math.min(now, fact.progressAt);
				await this.sql(
					"update ysq_crew set progress_at=greatest(progress_at,?::double precision) where project_id=:p and session_id=? and state='working'",
					at,
					sessionId,
				);
				continue;
			}
			const row = await this.thread(sessionId);
			if (row?.state !== "working" || !wake.user_id) continue;
			await this.noteThread(
				{
					sessionId,
					title: row.title,
					state: fact.turnStatus === "failed" ? "failed" : "finished",
					waitingOn: null,
					prUrl: row.prUrl,
					lastReply: null,
					userId: wake.user_id,
					projectId: "",
					ySquaredId: wake.y2_session_id,
				},
				now,
			);
		}
	}

	/** After a wake went out the alarm may need to move to the next schedule or signal. */
	rearmAfterSend(now: number) {
		return this.rearm(now);
	}

	// ------------------------------------------------------------- settings

	async settings(): Promise<YSquaredSettings> {
		const row = await this.wakeRow();
		return {
			stallNudges: row.stall_nudges === 1,
			modelChoice: row.model_choice !== 0,
			timezone: row.timezone,
		};
	}

	async saveSettings(patch: Partial<YSquaredSettings>, now: number) {
		if (patch.stallNudges !== undefined)
			await this.setWake("stall_nudges=?", patch.stallNudges ? 1 : 0);
		if (patch.modelChoice !== undefined)
			await this.setWake("model_choice=?", patch.modelChoice ? 1 : 0);
		if (patch.timezone !== undefined)
			await this.setWake("timezone=?", patch.timezone);
		return { settings: await this.settings(), alarmAt: await this.rearm(now) };
	}

	// ------------------------------------------------------------ schedules

	private scheduleView(row: ScheduleRow): ScheduleView {
		return {
			id: row.id,
			prompt: row.prompt,
			spec: JSON.parse(row.spec) as ScheduleSpec,
			timezone: row.tz,
			status: row.status as ScheduleStatus,
			nextDueAt: row.status === "active" ? row.next_due_at : null,
			lastRunAt: row.last_run_at,
		};
	}

	/** The active schedules, soonest first. */
	async schedules(): Promise<ScheduleView[]> {
		return (
			await this.sql<ScheduleRow>(
				"select * from ysq_schedule where project_id=:p and status='active' order by next_due_at",
			)
		).map((row) => this.scheduleView(row));
	}

	/** Proactive status for the settings and the schedule tool. */
	async proactiveStatus(now: number) {
		const row = await this.wakeRow();
		return {
			settings: await this.settings(),
			schedules: await this.schedules(),
			proactiveToday:
				now - row.proactive_day_start >= Y_SQUARED_DAY_MS
					? 0
					: row.proactive_today,
			proactiveLimit: Y_SQUARED_PROACTIVE_WAKES_PER_DAY,
		};
	}

	async createSchedule(
		draft: ScheduleDraft,
		target: { userId: string; ySquaredId: string },
		now: number,
	): Promise<
		| { ok: true; schedule: ScheduleView; alarmAt: number | null }
		| { ok: false; error: string }
	> {
		const active = (
			await this.sql<{ n: number }>(
				"select count(*)::int as n from ysq_schedule where project_id=:p and status='active'",
			)
		)[0]?.n;
		if ((active ?? 0) >= Y_SQUARED_SCHEDULE_LIMIT)
			return {
				ok: false,
				error: `This project already has ${Y_SQUARED_SCHEDULE_LIMIT} active schedules. Cancel one first.`,
			};
		const id = crypto.randomUUID().slice(0, 8);
		await this.sql(
			`insert into ysq_schedule(project_id,id,prompt,spec,tz,status,next_due_at,created_at)
			 values(:p,?,?,?,?,'active',?,?)`,
			id,
			draft.prompt,
			JSON.stringify(draft.spec),
			draft.timezone,
			draft.nextDueAt,
			now,
		);
		// Who the wake goes to: the schedule is made inside Y²'s own turn.
		await this.setWake(
			"user_id=?,y2_session_id=?",
			target.userId,
			target.ySquaredId,
		);
		const created = (
			await this.sql<ScheduleRow>(
				"select * from ysq_schedule where project_id=:p and id=?",
				id,
			)
		)[0] as ScheduleRow;
		return {
			ok: true,
			schedule: this.scheduleView(created),
			alarmAt: await this.rearm(now),
		};
	}

	async cancelSchedule(id: string) {
		const before = (
			await this.sql<{ n: number }>(
				"select count(*)::int as n from ysq_schedule where project_id=:p and id=? and status='active'",
				id,
			)
		)[0]?.n;
		await this.sql(
			"update ysq_schedule set status='cancelled',next_due_at=null where project_id=:p and id=? and status='active'",
			id,
		);
		return (before ?? 0) > 0;
	}

	/** One-time check-ins long overdue (the project was unreachable) are dropped, not fired late. */
	private async settleMissed(now: number) {
		await this.sql(
			"update ysq_schedule set status='missed' where project_id=:p and status='active' and next_due_at is not null and next_due_at<? and spec=?",
			now - Y_SQUARED_ONCE_MISSED_AFTER_MS,
			JSON.stringify({ kind: "once" }),
		);
	}

	/** Due schedules and stall signals; empty while a failed send holds them back. */
	private async dueProactive(now: number, wake: WakeRow) {
		if (now < wake.proactive_hold_until)
			return { schedules: [] as ScheduleRow[], signals: [] as StallSignal[] };
		return {
			schedules: await this.sql<ScheduleRow>(
				"select * from ysq_schedule where project_id=:p and status='active' and next_due_at<=? order by next_due_at",
				now,
			),
			signals:
				wake.stall_nudges === 1
					? stallSignals(await this.stallRows(), now)
					: [],
		};
	}

	/** A wake carrying these went out (or was skipped by the daily cap): they are not due again. */
	private async consumeProactive(items: DeliveredProactive, now: number) {
		for (const id of items.scheduleIds) {
			const row = (
				await this.sql<ScheduleRow>(
					"select * from ysq_schedule where project_id=:p and id=?",
					id,
				)
			)[0];
			if (row?.status !== "active") continue;
			const spec = JSON.parse(row.spec) as ScheduleSpec;
			const next = nextDueAt(spec, row.tz, now);
			if (next === null)
				await this.sql(
					"update ysq_schedule set status='done',next_due_at=null,last_run_at=? where project_id=:p and id=?",
					now,
					id,
				);
			else
				await this.sql(
					"update ysq_schedule set next_due_at=?,last_run_at=? where project_id=:p and id=?",
					next,
					now,
					id,
				);
		}
		for (const signal of items.signals)
			if (signal.kind === "stalled")
				await this.sql(
					"update ysq_crew set stall_nudged_for=? where project_id=:p and session_id=?",
					signal.workingSince,
					signal.sessionId,
				);
			else
				await this.sql(
					"update ysq_crew set reminded_at=?,remind_n=remind_n+1 where project_id=:p and session_id=?",
					now,
					signal.sessionId,
				);
	}

	/** Drops threads untouched for 30 days. */
	async prune(now: number) {
		await this.sql(
			"delete from ysq_schedule where project_id=:p and status<>'active' and coalesce(last_run_at,created_at)<?",
			now - Y_SQUARED_SCHEDULE_KEEP_MS,
		);
		await this.sql(
			"delete from ysq_crew where project_id=:p and updated_at<?",
			now - CREW_RETENTION_MS,
		);
		await this.sql(
			"delete from ysq_waiting_hint where project_id=:p and at<?",
			now - CREW_WAITING_HINT_TTL_MS,
		);
		await this.setWake("pruned_at=?", now);
	}

	/** Threads that need the person first (waiting, failed), then working, then the rest, newest first. */
	async list(limit = Y_SQUARED_THREAD_LIMIT): Promise<{
		reconciled: boolean;
		rows: CrewRow[];
	}> {
		const rows = await this.sql<Parameters<typeof toRow>[0]>(
			`select * from ysq_crew where project_id=:p order by
			 case state when 'waiting' then 0 when 'failed' then 0 when 'working' then 1 else 2 end,
			 last_active_at desc, updated_at desc limit ?`,
			Math.min(limit, Y_SQUARED_THREAD_LIMIT),
		);
		return {
			reconciled: (await this.wakeRow()).reconciled === 1,
			rows: rows.map(toRow),
		};
	}

	async thread(sessionId: string): Promise<CrewRow | null> {
		const row = (
			await this.sql<Parameters<typeof toRow>[0]>(
				"select * from ysq_crew where project_id=:p and session_id=?",
				sessionId,
			)
		)[0];
		return row ? toRow(row) : null;
	}

	/**
	 * The cold start's one fill from the sidebar's metadata. Rows a note
	 * already wrote win; nothing changes once reconciled.
	 */
	async reconcile(rows: readonly CrewRow[], limit = Y_SQUARED_THREAD_LIMIT) {
		if ((await this.wakeRow()).reconciled === 1) return false;
		for (const row of rows.slice(0, limit))
			await this.sql(
				`insert into ysq_crew(project_id,session_id,title,state,waiting_on,pr_url,last_reply,updated_at,
				 created_at,last_request,last_active_at,working_since)
				 values(:p,?,?,?,?,?,?,?,?,?,?,?) on conflict do nothing`,
				row.sessionId,
				row.title,
				row.state,
				row.waitingOn,
				row.prUrl,
				row.lastReply?.slice(0, CREW_REPLY_LIMIT) ?? null,
				row.updatedAt,
				row.createdAt,
				row.lastRequest?.slice(0, CREW_REQUEST_LIMIT) ?? null,
				row.lastActiveAt || row.updatedAt,
				row.state === "working" ? (row.workingSince ?? row.updatedAt) : null,
			);
		await this.setWake("reconciled=1");
		return true;
	}

	/** Whether the alarm is set and due: only the run that finds it so takes the wake. */
	async alarmDue(now: number) {
		const at = (await this.wakeRow()).alarm_at;
		return at !== null && at <= now;
	}

	/**
	 * The alarm fired. Sends one wake when a wake is pending and due, or a
	 * heartbeat is (a thread working long with no wake since); otherwise only
	 * re-arms. A send carries the changes since the last wake and who is
	 * still working: `body` is the message, `eventsUpTo` what to clear with
	 * `wakeSent` once it was enqueued.
	 */
	async takeWake(now: number) {
		await this.settleMissed(now);
		const state = await this.wakeState();
		const row = await this.wakeRow();
		const beat = await this.heartbeatDue(now, row);
		const pendingDue = state.pending && now >= (row.pending_due_at ?? 0);
		const heartbeatDue = beat !== null && now >= beat;
		const baseDue = pendingDue || heartbeatDue;
		const proactive = await this.dueProactive(now, row);
		const hasProactive =
			proactive.schedules.length > 0 || proactive.signals.length > 0;
		// A due wake with no change to tell and nothing proactive is only a
		// "still working" heartbeat: the model could answer nothing but
		// NOTHING_TO_REPORT (212 of 389 production wakes in 3 days), so it
		// costs a model turn for no message. Skip it; the heartbeat clock moves
		// on and the stall signals (proactive) still wake Y².
		if (
			baseDue &&
			!hasProactive &&
			(
				await this.sql<{ n: number }>(
					"select count(*)::int as n from ysq_wake_event where project_id=:p",
				)
			)[0]?.n === 0
		) {
			await this.setWake(
				"pending=0,pending_due_at=null,last_heartbeat_at=case when ?::boolean then ?::double precision else last_heartbeat_at end",
				heartbeatDue,
				now,
			);
			await this.saveWake({ ...state, pending: false, alarmAt: null });
			return {
				action: "none" as const,
				next: { ...state, pending: false, alarmAt: null },
				rearmAt: await this.rearm(now),
			};
		}
		if (!baseDue && !hasProactive) {
			// An early or stale alarm: nothing to send; set the next one.
			await this.saveWake({ ...state, alarmAt: null });
			return {
				action: "none" as const,
				next: { ...state, alarmAt: null },
				rearmAt: await this.rearm(now),
			};
		}
		let next: WakeState = { ...state, alarmAt: null, lastWakeAt: now };
		if (baseDue) {
			const urgent =
				((
					await this.sql<{ n: number }>(
						"select count(*)::int as n from ysq_wake_event where project_id=:p and kind in ('waiting','failed')",
					)
				)[0]?.n ?? 0) > 0;
			const decided = decideWake({ ...state, pending: true }, now, urgent);
			if (decided.action === "capped") {
				// A heartbeat held by the cap is not a pending wake. Due
				// schedules and signals wait for the window too.
				await this.saveWake({
					...decided.next,
					pending: state.pending,
					alarmAt: decided.retryAt ?? null,
				});
				return {
					...decided,
					action: "capped" as const,
					rearmAt: null as number | null,
				};
			}
			next = decided.next;
		}
		// Schedules, stall nudges and reminders count against their own daily
		// cap, so the hourly one of event wakes is never starved by them.
		let delivered = NO_PROACTIVE;
		let counted = false;
		if (hasProactive) {
			const items: DeliveredProactive = {
				scheduleIds: proactive.schedules.map((item) => item.id),
				signals: proactive.signals,
			};
			const cap = decideProactive(
				{
					dayStart: row.proactive_day_start,
					count: row.proactive_today,
				},
				now,
			);
			await this.setWake(
				"proactive_day_start=?,proactive_today=?",
				cap.next.dayStart,
				cap.next.count,
			);
			if (cap.allowed) {
				delivered = items;
				counted = true;
			} else await this.consumeProactive(items, now); // skipped for today, not replayed
		}
		if (!baseDue && !counted) {
			await this.saveWake({ ...state, alarmAt: null });
			return {
				action: "none" as const,
				next: { ...state, alarmAt: null },
				rearmAt: await this.rearm(now),
			};
		}
		await this.saveWake(next);
		if (baseDue)
			await this.setWake(
				"pending_due_at=null,last_heartbeat_at=case when ?::boolean then ?::double precision else last_heartbeat_at end",
				heartbeatDue,
				now,
			);
		const events = await this.sql<{
			id: number;
			kind: string;
			title: string;
			detail: string | null;
		}>(
			"select id,kind,title,detail from ysq_wake_event where project_id=:p order by id",
		);
		const body = crewWakeBody({
			events: events.map((event) => ({
				kind: event.kind as CrewWakeEvent["kind"],
				title: event.title,
				detail: event.detail,
			})),
			working: (await this.workingRows(now)).map((thread) => ({
				title: thread.title,
				since: thread.working_since,
			})),
			now,
			proactive: proactiveWakeLines({
				signals: delivered.signals,
				schedules: proactive.schedules
					.filter((item) => delivered.scheduleIds.includes(item.id))
					.map((item) => ({ id: item.id, prompt: item.prompt })),
			}),
		});
		return {
			action: "send" as const,
			next,
			body,
			eventsUpTo: events.at(-1)?.id ?? 0,
			// What this wake carries is not due again once it is enqueued
			// (rearmAfterSend then moves the alarm to the next one).
			rearmAt: await this.rearm(now, true),
			delivered,
			counted,
		};
	}

	/** The wake was enqueued: its changes are told, forget them; due schedules and signals it carried move on. */
	async wakeSent(
		eventsUpTo: number,
		delivered: DeliveredProactive = NO_PROACTIVE,
		now = Date.now(),
	) {
		await this.sql(
			"delete from ysq_wake_event where project_id=:p and id<=?",
			eventsUpTo,
		);
		await this.setWake("wake_failures=0");
		await this.consumeProactive(delivered, now);
	}

	/**
	 * Y² is mid-turn on a route that cannot take a steer: keep the wake (and
	 * every event that arrives meanwhile) and look again shortly, so they go
	 * out as ONE wake once the turn ends. No failure is counted and the hour's
	 * slot is given back. Held at most CREW_BUSY_HOLD_MAX_MS after the oldest
	 * event (the caller queues behind the turn then). Null: not held (too long).
	 */
	async holdWake(now: number): Promise<{ retryAt: number | null }> {
		const oldest = (
			await this.sql<{ at: number | null }>(
				"select min(at) as at from ysq_wake_event where project_id=:p",
			)
		)[0]?.at;
		if (
			oldest !== null &&
			oldest !== undefined &&
			now - oldest >= CREW_BUSY_HOLD_MAX_MS
		)
			return { retryAt: null };
		const state = await this.wakeState();
		const retryAt = now + CREW_BUSY_RECHECK_MS;
		await this.saveWake({
			...state,
			pending: true,
			wakesThisHour: Math.max(0, state.wakesThisHour - 1),
			alarmAt: null,
		});
		await this.setWake("pending_due_at=?", retryAt);
		return { retryAt: (await this.rearm(now)) ?? retryAt };
	}

	/**
	 * The wake could not be enqueued (a database hiccup, Y²'s chat not
	 * readable): it stays pending with its changes, due again after a growing
	 * wait, and the alarm is re-armed for it. Returns when to retry, null once
	 * it has failed too often (the next note re-arms it). A wake that carried
	 * schedules or signals gives its daily-cap slot back and holds them until
	 * the retry.
	 */
	async returnWake(
		now: number,
		hadProactive = false,
	): Promise<{ retryAt: number | null }> {
		const state = await this.wakeState();
		const failures = (await this.wakeRow()).wake_failures + 1;
		const retryAt = now + wakeRetryDelayMs(failures);
		await this.saveWake({
			...state,
			pending: true,
			wakesThisHour: Math.max(0, state.wakesThisHour - 1),
			alarmAt: null,
		});
		await this.setWake("wake_failures=?,pending_due_at=?", failures, retryAt);
		if (hadProactive)
			await this.setWake(
				"proactive_today=greatest(0,proactive_today-1),proactive_hold_until=?",
				retryAt,
			);
		if (failures >= CREW_WAKE_RETRIES) return { retryAt: null };
		return { retryAt: (await this.rearm(now)) ?? retryAt };
	}
}

function toRow(row: {
	session_id: string;
	title: string;
	state: string;
	waiting_on: string | null;
	pr_url: string | null;
	last_reply: string | null;
	last_request: string | null;
	updated_at: number;
	created_at: number;
	last_active_at: number;
	working_since?: number | null;
	person_msg?: string | null;
	person_msg_at?: number | null;
}): CrewRow {
	return {
		sessionId: row.session_id,
		title: row.title,
		state: row.state as CrewState,
		waitingOn: row.waiting_on,
		prUrl: row.pr_url,
		lastReply: row.last_reply,
		lastRequest: row.last_request,
		updatedAt: row.updated_at,
		createdAt: row.created_at,
		lastActiveAt: row.last_active_at || row.updated_at,
		workingSince: row.state === "working" ? (row.working_since ?? null) : null,
		personMessage: row.person_msg ?? null,
		personMessageAt: row.person_msg_at ?? 0,
	};
}

/**
 * A write to one project's crew: its lock is held and its wake row exists for
 * the whole of `run`, so two writers of one project never interleave (the
 * single writer the Durable Object was). Different projects run in parallel.
 */
export function crewTransaction<T>(
	projectId: string,
	run: (store: YSquaredCrewStore) => Promise<T>,
): Promise<T> {
	return withKeyedTransaction(`ysq:${projectId}`, async (query) => {
		const store = new YSquaredCrewStore(bindCrewSql(query, projectId));
		await store.ensure();
		return run(store);
	});
}

/** A read of one project's crew (no lock). */
export function crewRead<T>(
	projectId: string,
	run: (store: YSquaredCrewStore) => Promise<T>,
): Promise<T> {
	return run(new YSquaredCrewStore(bindCrewSql(poolQuery, projectId)));
}
