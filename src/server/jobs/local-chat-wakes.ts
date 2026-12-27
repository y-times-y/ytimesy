import { randomUUID } from "node:crypto";
import {
	CHAT_WAKE_LIMITS,
	chatWakeKey,
	chatWakeMessage,
	chatWakeQueueText,
	commandWakeRefusal,
	describeWakeTrigger,
	nextWakeDueAt,
	parseWakeCreate,
	WAKE_COMMAND_ALLOWED,
	type WakeDraft,
	type WakeInput,
	type WakeView,
	wakeListText,
} from "../../domain/chat-wake";
import type { HelperWake } from "../../domain/helper-wait";
import { wakeMessageId } from "../../domain/pull-request-wake";
import { formatLocal } from "../../domain/y-squared-proactive";
import type { LocalSendRequest } from "./local-send";

/**
 * Wakes of chats that live on this computer (src/domain/chat-wake.ts). The
 * server holds no record of such a chat, so the app keeps them and sends the
 * turn through its own queue. While the computer sleeps or the app is closed
 * nothing runs: a late wake runs at the next chance and says how late it is.
 */

const DAY = 24 * 60 * 60_000;
const MINUTE = 60_000;

export type LocalWake = WakeDraft & {
	readonly id: string;
	/** The agent that wakes: the chat itself, or one of its helpers. */
	readonly chatId: string;
	/** A helper's wake: the person's chat it works for, whose limits and page it shares. */
	readonly rootId?: string;
	readonly timezone: string;
	readonly status: "active" | "blocked" | "ended";
	readonly problem: string | null;
	/** Fires that were sent. */
	readonly fires: number;
	/** Written down before it is sent: a restart in between sends the same message again. */
	readonly sending: {
		readonly kind: "time" | "expired";
		readonly at: number;
		readonly dueAt: number;
	} | null;
	readonly failures: number;
	readonly notBefore: number;
	/** When it fired in the last day, for the daily limits. */
	readonly firedAt: readonly number[];
	readonly createdAt: number;
};

export type LocalWakeStore = {
	readonly all: () => readonly LocalWake[];
	readonly save: (wake: LocalWake) => void;
	readonly remove: (id: string) => void;
};

export type LocalChatWakesDeps = {
	readonly store: LocalWakeStore;
	/** The app's own queue (a helper's: its host): starts the turn now, or keeps it behind the running one. */
	readonly submit: (request: LocalSendRequest) => Promise<unknown>;
	/** The model route the chat last ran on; null when none is known. */
	readonly route: (chatId: string) => string | null;
	/** Whether the chat is still here: not archived, not moved to the cloud. */
	readonly live: (chatId: string) => boolean;
	/** The person's chat a helper works for; null: not a helper. Absent: no helpers here. */
	readonly rootOf?: (chatId: string) => string | null;
	/** The commands a chat and its helpers asked to be woken by. */
	readonly commandWakes?: (rootId: string) => {
		readonly running: number;
		readonly today: number;
	};
	/** The chat's wakes changed: its open page reads them again. */
	readonly changed?: (chatId: string) => void;
	readonly now?: () => number;
	readonly timezone?: () => string;
	readonly intervalMs?: number;
};

const NOT_ON_A_COMPUTER = (what: string) =>
	`Not created. This chat is on the person's own computer, and ${what} cannot reach it there. Wait with a command instead (for GitHub: gh run watch, or gh pr checks --watch), or with a time.`;

const taken = (outcome: unknown) => {
	const result = outcome as { started?: boolean; queued?: boolean } | null;
	return result?.started === true || result?.queued === true;
};

const toView = (wake: LocalWake): WakeView => ({
	id: wake.id,
	reason: wake.reason,
	trigger: wake.trigger,
	repeats: wake.repeats,
	status: wake.status === "blocked" ? "blocked" : "active",
	dueAt: wake.dueAt,
	expiresAt: wake.expiresAt,
	problem: wake.status === "blocked" ? wake.problem : null,
	...(wake.rootId ? { helperId: wake.chatId } : {}),
});

const rootIdOf = (wake: LocalWake) => wake.rootId ?? wake.chatId;

export function createLocalChatWakes(deps: LocalChatWakesDeps) {
	const { store } = deps;
	const now = deps.now ?? Date.now;
	const timezone =
		deps.timezone ?? (() => Intl.DateTimeFormat().resolvedOptions().timeZone);
	let ticking: Promise<void> | null = null;

	const save = (wake: LocalWake) => {
		store.save(wake);
		deps.changed?.(rootIdOf(wake));
	};
	const end = (wake: LocalWake) =>
		save({ ...wake, status: "ended", sending: null, dueAt: null });
	const active = () => store.all().filter((wake) => wake.status === "active");
	const unended = (belongs: (wake: LocalWake) => boolean) =>
		store
			.all()
			.filter((wake) => wake.status !== "ended" && belongs(wake))
			.sort((a, b) => a.createdAt - b.createdAt);
	const own = (chatId: string) => unended((wake) => wake.chatId === chatId);
	const ofTree = (rootId: string) =>
		unended((wake) => rootIdOf(wake) === rootId);

	function create(chatId: string, input: WakeInput) {
		const parsed = parseWakeCreate(input, { now: now(), timezone: timezone() });
		if (!parsed.ok) return `Not created. ${parsed.error}`;
		const helperOf = deps.rootOf?.(chatId) ?? null;
		const rootId = helperOf ?? chatId;
		// The command itself is started in the chat's folder, by the agent's own turn.
		if (parsed.kind === "command")
			return (
				commandWakeRefusal(
					deps.commandWakes?.(rootId) ?? { running: 0, today: 0 },
				) ?? WAKE_COMMAND_ALLOWED
			);
		const { draft } = parsed;
		if (draft.trigger.kind !== "time")
			return NOT_ON_A_COMPUTER(
				draft.trigger.kind === "github" ? "GitHub's events" : "a web address",
			);
		const waiting = active();
		if (
			waiting.filter((wake) => rootIdOf(wake) === rootId).length >=
			CHAT_WAKE_LIMITS.activePerChat
		)
			return `Not created. This chat and its helpers already have ${CHAT_WAKE_LIMITS.activePerChat} active wakes. Cancel one first.`;
		if (waiting.length >= CHAT_WAKE_LIMITS.activePerAccount)
			return `Not created. This computer already has ${CHAT_WAKE_LIMITS.activePerAccount} active wakes. Cancel one first.`;
		const zone = draft.trigger.timezone;
		const wake: LocalWake = {
			...draft,
			id: randomUUID(),
			chatId,
			...(helperOf ? { rootId: helperOf } : {}),
			timezone: zone,
			status: "active",
			problem: null,
			fires: 0,
			sending: null,
			failures: 0,
			notBefore: 0,
			firedAt: [],
			createdAt: now(),
		};
		save(wake);
		return [
			`You wake up for ${draft.reason} (id ${wake.id}): ${describeWakeTrigger(draft.trigger)}.`,
			`Next: ${formatLocal(draft.dueAt as number, zone)} (${zone}).`,
			draft.expiresAt === null
				? null
				: `It ends ${formatLocal(draft.expiresAt, zone)} (${zone}).`,
			"It runs while this computer is on and ytimesy is open; otherwise it waits and runs late, at the next chance.",
		]
			.filter(Boolean)
			.join("\n");
	}

	/** Ends one of these; false when it is none of them. */
	function cancelOf(wakes: readonly LocalWake[], id: string) {
		const wake = wakes.find((entry) => entry.id === id);
		if (wake) end(wake);
		return wake !== undefined;
	}

	/** When the daily limits allow the chat's next fire; null: now. */
	function allowedAgainAt(rootId: string, at: number) {
		const fired = store
			.all()
			.flatMap((wake) =>
				wake.firedAt
					.filter((time) => time > at - DAY)
					.map((time) => ({ time, own: rootIdOf(wake) === rootId })),
			);
		const over = (times: number[], limit: number) =>
			times.length < limit
				? 0
				: (times.sort((a, b) => b - a)[limit - 1] as number) + DAY;
		return (
			Math.max(
				over(
					fired.filter((entry) => entry.own).map((entry) => entry.time),
					CHAT_WAKE_LIMITS.firesPerChatPerDay,
				),
				over(
					fired.map((entry) => entry.time),
					CHAT_WAKE_LIMITS.firesPerAccountPerDay,
				),
			) || null
		);
	}

	function begun(wake: LocalWake, at: number): LocalWake | null {
		if (wake.sending) return wake;
		const again = allowedAgainAt(rootIdOf(wake), at);
		if (again !== null) {
			save({ ...wake, notBefore: again });
			return null;
		}
		const due = wake.dueAt !== null && wake.dueAt <= at;
		const expired = wake.expiresAt !== null && wake.expiresAt <= at;
		const started: LocalWake = {
			...wake,
			sending: {
				kind: expired || !due ? "expired" : "time",
				at,
				dueAt: (expired ? wake.expiresAt : wake.dueAt) ?? at,
			},
			firedAt: [...wake.firedAt.filter((time) => time > at - DAY), at],
		};
		store.save(started);
		return started;
	}

	async function fire(wake: LocalWake) {
		const at = now();
		const modelId = deps.route(wake.chatId);
		const started = begun(wake, at);
		if (!started?.sending) return;
		const { sending } = started;
		const key = chatWakeKey(started.id, started.fires + 1);
		const outcome = modelId
			? await deps
					.submit({
						chatId: started.chatId,
						text: chatWakeQueueText(
							started.id,
							started.fires + 1,
							chatWakeMessage({
								wake: started,
								fire: sending,
								events: [],
								moreEvents: 0,
								timezone: started.timezone,
								helper: started.rootId !== undefined,
							}),
						),
						sentBy: "wake",
						modelId,
						clientTurnId: wakeMessageId(`turn:${key}`),
						messageId: wakeMessageId(key),
					})
					.catch(() => null)
			: null;
		// Cancelled while it was being sent: the cancel stands.
		const current = store.all().find((entry) => entry.id === started.id);
		if (current?.status !== "active") return;
		if (!taken(outcome)) {
			const failures = started.failures + 1;
			save({
				...started,
				failures,
				notBefore: at + Math.min(30, 2 ** failures) * MINUTE,
				...(failures >= CHAT_WAKE_LIMITS.deliveryAttempts
					? {
							status: "blocked" as const,
							problem: modelId
								? "The chat could not be woken."
								: "The chat has no model on this computer.",
						}
					: {}),
			});
			return;
		}
		const sent: LocalWake = {
			...started,
			fires: started.fires + 1,
			sending: null,
			failures: 0,
			notBefore: 0,
		};
		if (!started.repeats || sending.kind === "expired") end(sent);
		else
			save({
				...sent,
				dueAt: nextWakeDueAt(started.trigger, sending.dueAt, at),
			});
	}

	async function runDue() {
		const at = now();
		for (const wake of store.all()) {
			if (wake.status === "ended") {
				if (!wake.firedAt.some((time) => time > at - DAY))
					store.remove(wake.id);
				continue;
			}
			if (!deps.live(rootIdOf(wake))) {
				end(wake);
				continue;
			}
			if (wake.status !== "active" || wake.notBefore > at) continue;
			const due =
				wake.sending !== null ||
				(wake.dueAt !== null && wake.dueAt <= at) ||
				(wake.expiresAt !== null && wake.expiresAt <= at);
			if (due) await fire(wake);
		}
	}

	const tick = () => {
		ticking ??= runDue().finally(() => {
			ticking = null;
		});
		return ticking;
	};
	let timer: ReturnType<typeof setInterval> | null = null;

	return {
		/** wake_me's answer for a chat on this computer. */
		answer(chatId: string, input: WakeInput): string {
			if (input.action === "create") return create(chatId, input);
			if (input.action === "list")
				return wakeListText(own(chatId).map(toView), timezone());
			return input.id && cancelOf(own(chatId), input.id)
				? "Cancelled."
				: "No active wake of this chat has that id.";
		},
		/** What the chat's page shows, its helpers' wakes too, and the person's Cancel there. */
		waiting: (rootId: string) => ofTree(rootId).map(toView),
		cancel: (rootId: string, id: string) => cancelOf(ofTree(rootId), id),
		/** What a helper waits for (helper-wait.ts); what it has not read yet is in its host's inbox. */
		ofHelper: (helperId: string): HelperWake[] =>
			own(helperId)
				.filter((wake) => wake.status === "active")
				.map((wake) => ({
					id: wake.id,
					reason: wake.reason,
					repeats: wake.repeats,
					active: true,
					fires: wake.fires,
					unread: false,
				})),
		/** These helpers were stopped, or have reported: nothing wakes them again. */
		endOf(helperIds: readonly string[]) {
			for (const wake of unended((entry) => helperIds.includes(entry.chatId)))
				end(wake);
		},
		tick,
		/** Looks every few seconds: a timer set for hours would not see the computer sleep. */
		start() {
			const look = () => void tick().catch(() => undefined);
			timer ??= setInterval(look, deps.intervalMs ?? 5_000);
			timer.unref?.();
			look();
		},
		stop() {
			if (timer) clearInterval(timer);
			timer = null;
		},
	};
}
export type LocalChatWakes = ReturnType<typeof createLocalChatWakes>;
