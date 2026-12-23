import { childTaskEventQueueText } from "../../domain/child-task-activity";
import {
	CREW_BURST_GAP_MS,
	CREW_EVENT_LIMIT,
	CREW_HOUR_MS,
	CREW_STARTED_WAKE_EVERY_MS,
	CREW_URGENT_WAKES_PER_HOUR,
	CREW_WAKES_PER_HOUR,
	type CrewNote,
	type CrewWakeEvent,
	crewEventIsUrgent,
	crewSettledDetail,
	crewWakeBody,
	heartbeatDueAt,
} from "../../domain/y-squared-crew";
import {
	decideProactive,
	nextTypicalWorkMs,
	proactiveWakeLines,
	type StallRow,
	stallDueAt,
	stallSignals,
} from "../../domain/y-squared-proactive";
import type { LocalSendRequest } from "./local-send";

/**
 * The computer's own crew wakes (docs/design/local-first-chats.md 3.7: "the
 * wakes (a thread settled) become local events"), with the cloud crew's rules
 * (y-squared-crew-pg.ts): a thread of a project on this computer settles
 * (finished, needs the person, failed) or the person starts it with a message,
 * and the project's Super agent on this computer is woken, built from the same
 * lines the cloud's crew writes (crewSettledDetail, crewWakeBody), through the
 * same local queue a message from the app's window takes. A thread started
 * again within ten minutes of its last start wake is held and told at the next
 * wake. While threads work, a heartbeat (five minutes quiet, then every ten)
 * carries what was held, and a thread working far past its usual turn is a
 * stall signal, once per run. Caps as the cloud's: 60 wakes an hour a project
 * (120 for urgent ones), 48 proactive wakes a day; one wake covers a burst
 * within a second. Nothing of it leaves the computer.
 *
 * What it does not do (the cloud crew does): run schedules, or remind of a
 * thread waiting long on the person. Its clocks live in the app's memory: a
 * restart starts them again.
 */

/** The project a settled chat belongs to, when that project has a Super agent here. */
export type LocalY2Target = {
	readonly projectId: string;
	readonly y2ChatId: string;
	/** The project's folder: a Super agent that never ran starts there. */
	readonly folder: string;
};

/** What a settled thread says, from its own items (crewFromSettledItems). */
export type LocalSettledNote = Pick<
	CrewNote,
	| "title"
	| "state"
	| "waitingOn"
	| "prUrl"
	| "ask"
	| "canvas"
	| "failure"
	| "result"
>;

export type LocalY2WakeDeps = {
	/** What the person (or another thread) asked to start a chat's running turn; null for none (crewRequestFromStartItems). */
	readonly requestOf?: (chatId: string) => string | null;
	/** The thread's title as the sidebar shows it; null before it has one. */
	readonly titleOf?: (chatId: string) => string | null;
	/** Null for a chat that wakes nobody: a Super agent, a helper, a chat in no project or in one whose Super agent is off. */
	readonly targetOf: (chatId: string) => LocalY2Target | null;
	/** The project's target as it is now (its Super agent may be archived while a wake waits); absent: the one noted. */
	readonly liveTarget?: (projectId: string) => LocalY2Target | null;
	/** The settled turn's note; null when the chat cannot be read. */
	readonly noteOf: (
		chatId: string,
		settled: "completed" | "failed",
	) => LocalSettledNote | null;
	/** The project's threads that are working now. */
	readonly working: (projectId: string) => readonly {
		readonly id: string;
		readonly title: string;
		readonly since: number;
	}[];
	/** The route the wake runs on: the Super agent's own last one, else the thread's (local/<provider>/<model>). */
	readonly routeFor: (y2ChatId: string, threadId: string) => string | null;
	/** Whether the Super agent's chat has run here before (a first wake opens it in the project). */
	readonly exists: (chatId: string) => boolean;
	/** The app's local queue: starts the turn now, or keeps it behind the Super agent's running turn. */
	readonly submit: (request: LocalSendRequest) => Promise<unknown>;
	readonly newId: () => string;
	readonly now?: () => number;
	readonly log?: (line: Record<string, unknown>) => void;
};

type Pending = {
	readonly target: LocalY2Target;
	readonly events: CrewWakeEvent[];
	/** Threads whose turn settled in this batch: not working any more. */
	readonly settledThreads: Set<string>;
	/** The thread the batch heard of last (whose route a first wake may take). */
	lastThread: string | null;
	timer: ReturnType<typeof setTimeout> | null;
};

type ProjectClock = {
	target: LocalY2Target;
	lastWakeAt: number;
	lastHeartbeatAt: number;
	beat: ReturnType<typeof setTimeout> | null;
	proactive: { dayStart: number; count: number };
};

/** A running thread as the wakes track it (its start, its usual turn, its stall nudge). */
type Thread = {
	projectId: string;
	title: string;
	since: number | null;
	typicalWorkMs: number;
	stallNudgedFor: number;
	startWakeAt: number;
};

export function createLocalY2Wakes(deps: LocalY2WakeDeps) {
	const now = deps.now ?? Date.now;
	const log = deps.log ?? (() => undefined);
	/** Each settled turn wakes once (a turn's last write can be told more than once). */
	const told = new Set<string>();
	/** Each started turn is heard once (every progress event of a turn names it). */
	const heard = new Set<string>();
	const pending = new Map<string, Pending>();
	const clocks = new Map<string, ProjectClock>();
	const hour = new Map<string, { start: number; count: number }>();
	const threads = new Map<string, Thread>();

	const remember = (set: Set<string>, key: string) => {
		set.add(key);
		if (set.size > 2000) set.delete(set.values().next().value as string);
	};
	const clockOf = (target: LocalY2Target) => {
		const held = clocks.get(target.projectId);
		if (held) {
			held.target = target;
			return held;
		}
		const made: ProjectClock = {
			target,
			lastWakeAt: 0,
			lastHeartbeatAt: 0,
			beat: null,
			proactive: { dayStart: 0, count: 0 },
		};
		clocks.set(target.projectId, made);
		return made;
	};
	const batchOf = (target: LocalY2Target) => {
		const held = pending.get(target.projectId);
		if (held) return held;
		const made: Pending = {
			target,
			events: [],
			settledThreads: new Set(),
			lastThread: null,
			timer: null,
		};
		pending.set(target.projectId, made);
		return made;
	};
	/** The project's working threads, each from its own start when this app saw it. */
	const workingOf = (projectId: string) =>
		deps.working(projectId).map((thread) => ({
			...thread,
			since: threads.get(thread.id)?.since ?? thread.since,
		}));
	const stallRows = (projectId: string): StallRow[] =>
		workingOf(projectId).map((thread) => {
			const held = threads.get(thread.id);
			return {
				sessionId: thread.id,
				title: thread.title,
				state: "working",
				workingSince: thread.since,
				updatedAt: thread.since,
				typicalWorkMs: held?.typicalWorkMs ?? 0,
				stallNudgedFor: held?.stallNudgedFor ?? 0,
				remindedAt: 0,
				remindCount: 0,
			};
		});

	/** Sends the project's wake: what the batch holds, who is working, and any proactive lines. */
	const send = (projectId: string, proactive: readonly string[] = []) => {
		const batch = pending.get(projectId);
		const clock = clocks.get(projectId);
		if (batch?.timer) clearTimeout(batch.timer);
		if (batch) batch.timer = null;
		const noted = batch?.target ?? clock?.target;
		if (!noted || (!batch?.events.length && !proactive.length)) return false;
		const target = deps.liveTarget ? deps.liveTarget(projectId) : noted;
		if (!target) {
			// Nobody is left to tell: its Super agent was archived meanwhile.
			pending.delete(projectId);
			return false;
		}
		const at = now();
		const events = batch?.events ?? [];
		if (events.length) {
			const urgent = events.some((event) => crewEventIsUrgent(event.kind));
			const used = hour.get(projectId);
			const window =
				used && at - used.start < CREW_HOUR_MS ? used : { start: at, count: 0 };
			if (
				window.count >=
				(urgent ? CREW_URGENT_WAKES_PER_HOUR : CREW_WAKES_PER_HOUR)
			) {
				// Held, as the cloud's capped wake: the next wake once the window allows tells it.
				log({ wake: "capped", project: projectId.slice(0, 8) });
				if (!proactive.length) return false;
			} else
				hour.set(projectId, { start: window.start, count: window.count + 1 });
		}
		const threadId =
			batch?.lastThread ?? workingOf(projectId).at(-1)?.id ?? target.y2ChatId;
		const modelId = deps.routeFor(target.y2ChatId, threadId);
		if (!modelId) {
			log({ wake: "no-route", project: projectId.slice(0, 8) });
			return false;
		}
		pending.delete(projectId);
		const clockNow = clockOf(target);
		clockNow.lastWakeAt = at;
		const body = crewWakeBody({
			events: events.slice(-CREW_EVENT_LIMIT),
			// A thread of this batch settled: it is not working any more.
			working: workingOf(projectId).filter(
				(thread) => !batch?.settledThreads.has(thread.id),
			),
			now: at,
			proactive,
		});
		const first = !deps.exists(target.y2ChatId);
		void deps
			.submit({
				chatId: target.y2ChatId,
				// The marker hides it from the chat as the cloud's wake is hidden: it is
				// ytimesy's note to the Super agent, never the person's message.
				text: `${childTaskEventQueueText(`y2:${at}`)}\n${body}`,
				sentBy: "wake",
				modelId,
				clientTurnId: deps.newId(),
				...(first
					? {
							newChat: {
								projectId: target.projectId,
								folder: target.folder,
							},
						}
					: {}),
			})
			.then(
				(outcome) =>
					log({
						wake: "sent",
						project: projectId.slice(0, 8),
						events: events.length,
						proactive: proactive.length,
						outcome: JSON.stringify(outcome).slice(0, 120),
					}),
				() => log({ wake: "failed", project: projectId.slice(0, 8) }),
			);
		armBeat(projectId);
		return true;
	};

	/** A change to tell: at once, unless a wake went out under a second ago (then one wake covers the burst). */
	const wakeSoon = (projectId: string) => {
		const batch = pending.get(projectId);
		if (!batch || batch.timer) return;
		const since = now() - (clocks.get(projectId)?.lastWakeAt ?? 0);
		batch.timer = setTimeout(
			() => send(projectId),
			Math.max(0, CREW_BURST_GAP_MS - since),
		);
		batch.timer.unref?.();
	};

	/** The project's next heartbeat or stall check, while any of its threads works. */
	function armBeat(projectId: string) {
		const clock = clocks.get(projectId);
		if (!clock) return;
		if (clock.beat) clearTimeout(clock.beat);
		clock.beat = null;
		let working: ReturnType<typeof workingOf>;
		try {
			working = workingOf(projectId);
		} catch {
			return;
		}
		if (!working.length) return;
		const at = now();
		const dues = [
			heartbeatDueAt({
				workingSince: working.map((thread) => thread.since),
				lastWakeAt: clock.lastWakeAt,
				lastHeartbeatAt: clock.lastHeartbeatAt,
				now: at,
			}),
			...stallRows(projectId).map((row) => stallDueAt(row, at)),
		].filter((due): due is number => due !== null);
		if (!dues.length) return;
		clock.beat = setTimeout(
			() => beat(projectId),
			Math.max(0, Math.min(...dues) - at),
		);
		clock.beat.unref?.();
	}

	/** A heartbeat or stall check came due: wakes only when there is something to tell. */
	function beat(projectId: string) {
		const clock = clocks.get(projectId);
		if (!clock) return;
		clock.beat = null;
		const at = now();
		let working: ReturnType<typeof workingOf>;
		try {
			working = workingOf(projectId);
		} catch {
			return;
		}
		const due = heartbeatDueAt({
			workingSince: working.map((thread) => thread.since),
			lastWakeAt: clock.lastWakeAt,
			lastHeartbeatAt: clock.lastHeartbeatAt,
			now: at,
		});
		const heartbeatDue = due !== null && at >= due;
		if (heartbeatDue) clock.lastHeartbeatAt = at;
		let signals = stallSignals(stallRows(projectId), at);
		if (signals.length) {
			const cap = decideProactive(clock.proactive, at);
			clock.proactive = cap.next;
			// Each run is nudged once, sent or not (the cloud skips it for the day).
			for (const signal of signals) {
				const held = threads.get(signal.sessionId);
				if (held && signal.kind === "stalled")
					held.stallNudgedFor = signal.workingSince;
			}
			if (!cap.allowed) signals = [];
		}
		const proactive = proactiveWakeLines({ signals, schedules: [] });
		// A heartbeat with nothing new and no signal is skipped (the cloud's
		// "still working" wake answered nothing but NOTHING_TO_REPORT).
		const held = (pending.get(projectId)?.events.length ?? 0) > 0;
		if ((heartbeatDue && held) || proactive.length) {
			if (send(projectId, proactive)) return;
		}
		armBeat(projectId);
	}

	const targetFor = (chatId: string) => {
		try {
			const target = deps.targetOf(chatId);
			return target && target.y2ChatId !== chatId ? target : null;
		} catch {
			return null;
		}
	};

	return {
		/** A turn's first write: the person (or another thread) started a thread of the project. */
		started(input: { readonly chatId: string; readonly turnId: string }) {
			if (heard.has(input.turnId)) return;
			remember(heard, input.turnId);
			const target = targetFor(input.chatId);
			if (!target) return;
			const at = now();
			const clock = clockOf(target);
			const thread: Thread = threads.get(input.chatId) ?? {
				projectId: target.projectId,
				title: "Untitled",
				since: null,
				typicalWorkMs: 0,
				stallNudgedFor: 0,
				startWakeAt: 0,
			};
			thread.since = at;
			threads.set(input.chatId, thread);
			let request: string | null = null;
			try {
				request = deps.requestOf?.(input.chatId) ?? null;
			} catch {
				request = null;
			}
			if (request) {
				let title: string | null = null;
				try {
					title = deps.titleOf?.(input.chatId) ?? null;
				} catch {
					title = null;
				}
				title ||= request.split("\n")[0]?.slice(0, 80) || thread.title;
				thread.title = title;
				// At most every ten minutes a thread: a start within that is told at the next wake.
				const wakes = at - thread.startWakeAt >= CREW_STARTED_WAKE_EVERY_MS;
				const batch = batchOf(target);
				batch.events.push({
					kind: wakes ? "started" : "direct",
					title,
					detail: request,
				});
				batch.lastThread = input.chatId;
				if (wakes) {
					thread.startWakeAt = at;
					wakeSoon(target.projectId);
				}
			}
			if (!clock.beat) armBeat(target.projectId);
		},

		/** A turn's last write (onLocalProgress `settled`): wakes its project's Super agent. */
		settled(input: {
			readonly chatId: string;
			readonly turnId: string;
			readonly settled: "completed" | "failed" | "cancelled";
		}) {
			const thread = threads.get(input.chatId);
			if (thread?.since) {
				thread.typicalWorkMs = nextTypicalWorkMs(
					thread.typicalWorkMs,
					now() - thread.since,
				);
				thread.since = null;
			}
			// A turn the person stopped is their own doing: nothing to tell.
			if (input.settled === "cancelled") return;
			if (told.has(input.turnId)) return;
			remember(told, input.turnId);
			const target = targetFor(input.chatId);
			if (!target) return;
			let note: LocalSettledNote | null;
			try {
				note = deps.noteOf(input.chatId, input.settled);
			} catch {
				return;
			}
			if (!note) return;
			clockOf(target);
			const batch = batchOf(target);
			batch.events.push({
				kind: note.state,
				title: note.title || "Untitled",
				detail: crewSettledDetail(note),
			});
			batch.settledThreads.add(input.chatId);
			batch.lastThread = input.chatId;
			wakeSoon(target.projectId);
		},
	};
}
