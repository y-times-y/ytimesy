import { childTaskEventQueueText } from "../../domain/child-task-activity";
import {
	CREW_BURST_GAP_MS,
	CREW_EVENT_LIMIT,
	CREW_HOUR_MS,
	CREW_URGENT_WAKES_PER_HOUR,
	CREW_WAKES_PER_HOUR,
	type CrewNote,
	type CrewWakeEvent,
	crewEventIsUrgent,
	crewSettledDetail,
	crewWakeBody,
} from "../../domain/y-squared-crew";
import type { LocalSendRequest } from "./local-send";

/**
 * The computer's own crew wakes (docs/design/local-first-chats.md 3.7: "the
 * wakes (a thread settled) become local events"). A thread of a project on
 * this computer settles (finished, needs the person, failed): the project's
 * Super agent on this computer is sent one wake, at once, built from the same
 * lines the cloud's crew writes (crewSettledDetail, crewWakeBody), through
 * the same local queue a message from the app's window takes. Nothing of it
 * leaves the computer.
 *
 * What it does not do (the cloud crew does): wake for a thread the person
 * started, heartbeat a long-running thread, or run schedules.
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
	/** Null for a chat that wakes nobody: a Super agent, a helper, a chat in no project or in one whose Super agent is off. */
	readonly targetOf: (chatId: string) => LocalY2Target | null;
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
	readonly threads: Set<string>;
	timer: ReturnType<typeof setTimeout> | null;
};

export function createLocalY2Wakes(deps: LocalY2WakeDeps) {
	const now = deps.now ?? Date.now;
	const log = deps.log ?? (() => undefined);
	/** Each settled turn wakes once (a turn's last write can be told more than once). */
	const told = new Set<string>();
	const pending = new Map<string, Pending>();
	const lastWakeAt = new Map<string, number>();
	const hour = new Map<string, { start: number; count: number }>();

	const send = (projectId: string) => {
		const batch = pending.get(projectId);
		pending.delete(projectId);
		if (!batch?.events.length) return;
		const at = now();
		const urgent = batch.events.some((event) => crewEventIsUrgent(event.kind));
		const used = hour.get(projectId);
		const window =
			used && at - used.start < CREW_HOUR_MS ? used : { start: at, count: 0 };
		if (
			window.count >=
			(urgent ? CREW_URGENT_WAKES_PER_HOUR : CREW_WAKES_PER_HOUR)
		) {
			log({ wake: "capped", project: projectId.slice(0, 8) });
			return;
		}
		const threadId = [...batch.threads].at(-1) as string;
		const modelId = deps.routeFor(batch.target.y2ChatId, threadId);
		if (!modelId) {
			log({ wake: "no-route", project: projectId.slice(0, 8) });
			return;
		}
		hour.set(projectId, { start: window.start, count: window.count + 1 });
		lastWakeAt.set(projectId, at);
		const body = crewWakeBody({
			events: batch.events.slice(-CREW_EVENT_LIMIT),
			// A thread of this batch settled: it is not working any more.
			working: deps
				.working(projectId)
				.filter((thread) => !batch.threads.has(thread.id)),
			now: at,
		});
		const first = !deps.exists(batch.target.y2ChatId);
		void deps
			.submit({
				chatId: batch.target.y2ChatId,
				// The marker hides it from the chat as the cloud's wake is hidden: it is
				// ytimesy's note to the Super agent, never the person's message.
				text: `${childTaskEventQueueText(`y2:${at}`)}\n${body}`,
				modelId,
				clientTurnId: deps.newId(),
				...(first
					? {
							newChat: {
								projectId: batch.target.projectId,
								folder: batch.target.folder,
							},
						}
					: {}),
			})
			.then(
				(outcome) =>
					log({
						wake: "sent",
						project: projectId.slice(0, 8),
						events: batch.events.length,
						outcome: JSON.stringify(outcome).slice(0, 120),
					}),
				() => log({ wake: "failed", project: projectId.slice(0, 8) }),
			);
	};

	return {
		/** A turn's last write (onLocalProgress `settled`): wakes its project's Super agent. */
		settled(input: {
			readonly chatId: string;
			readonly turnId: string;
			readonly settled: "completed" | "failed" | "cancelled";
		}) {
			// A turn the person stopped is their own doing: nothing to tell.
			if (input.settled === "cancelled") return;
			if (told.has(input.turnId)) return;
			told.add(input.turnId);
			if (told.size > 2000) told.delete(told.values().next().value as string);
			let target: LocalY2Target | null;
			let note: LocalSettledNote | null;
			try {
				target = deps.targetOf(input.chatId);
				if (!target || target.y2ChatId === input.chatId) return;
				note = deps.noteOf(input.chatId, input.settled);
			} catch {
				return;
			}
			if (!note) return;
			const batch: Pending = pending.get(target.projectId) ?? {
				target,
				events: [],
				threads: new Set(),
				timer: null,
			};
			batch.events.push({
				kind: note.state,
				title: note.title || "Untitled",
				detail: crewSettledDetail(note),
			});
			batch.threads.add(input.chatId);
			pending.set(target.projectId, batch);
			if (batch.timer) return;
			// At once, unless a wake went out under a second ago: then one wake covers the burst.
			const since = now() - (lastWakeAt.get(target.projectId) ?? 0);
			const projectId = target.projectId;
			batch.timer = setTimeout(
				() => send(projectId),
				Math.max(0, CREW_BURST_GAP_MS - since),
			);
			batch.timer.unref?.();
		},
	};
}
