import { SessionItemId } from "../../domain/ids";
import type { SessionItem } from "../../domain/session-item";
import { TurnBoxLeaseLost, type TurnBoxTurnSession } from "./turn-box-client";

/**
 * A turn the app's own window started on this computer always ends in the
 * store: a run that threw, returned without settling or went silent is ended
 * as failed with a plain reason, so the chat is not "running" for hours and
 * the queue behind it moves on.
 *
 * Liveness, for the silence bound, is real work only:
 *  - a new or changed item (a token, a tool, a plan: the progress and the
 *    checkpoint writes; a write that changed nothing is not progress),
 *  - an in-progress tool call (a running command, an edit, an MCP tool, a
 *    search: it may wait on the person for an approval, however long),
 *  - held work (`holdWork`: the model's own process, alive until it exits).
 * Heartbeats and lease renewals are not liveness: a stuck turn keeps sending
 * them.
 */

/** A turn with none of the above for this long is ended as failed. */
export const LOCAL_TURN_SILENT_MS = 10 * 60_000;
/** How often the bound is looked at. */
export const LOCAL_TURN_CHECK_MS = 30_000;
/** A Stop the run does not honour within this is settled as cancelled by the app. */
export const LOCAL_TURN_STOP_GRACE_MS = 90_000;
/** Longest the settling write itself may take. */
const SETTLE_WRITE_MS = 10_000;

export const LOCAL_TURN_SILENT_MESSAGE =
	"This run stopped answering (no progress for several minutes), so ytimesy ended it. Send your message again.";
export const LOCAL_TURN_UNSETTLED_MESSAGE =
	"This run stopped before it finished. Send your message again.";

/** The turns running on this computer now (the store's abandoned-turn sweep spares them). */
export const liveLocalTurns = new Set<string>();

export type LocalTurnGuardOptions = {
	readonly silentMs?: number;
	readonly checkMs?: number;
	readonly stopGraceMs?: number;
	readonly now?: () => number;
	/** The run ended without settling (content-free: the error's class, or the outcome). */
	readonly onUnsettled?: (info: {
		readonly why: "threw" | "returned" | "silent" | "stop-ignored";
		readonly errorClass?: string;
	}) => void;
};

const TOOL_KINDS: ReadonlySet<string> = new Set([
	"commandExecution",
	"fileChange",
	"mcpToolCall",
	"dynamicToolCall",
	"webSearch",
]);

const signature = (items: readonly SessionItem[]) => {
	const last = items.at(-1);
	let size = 0;
	try {
		size = last ? JSON.stringify(last).length : 0;
	} catch {
		size = 0;
	}
	return `${items.length}:${size}`;
};

const toolRunning = (items: readonly SessionItem[]) =>
	items.some(
		(item) =>
			TOOL_KINDS.has(item.kind) &&
			(item as { status?: unknown }).status === "inProgress",
	);

const within = <T>(work: Promise<T>, ms: number) =>
	Promise.race([
		work,
		new Promise<never>((_, reject) =>
			setTimeout(() => reject(new Error("timeout")), ms).unref?.(),
		),
	]);

/**
 * Runs `run` with a watched view of the session. Returns the run's outcome, or
 * "failed" / "cancelled" when the guard settled the turn itself. A turn another
 * runner owns now (`TurnBoxLeaseLost`) is rethrown untouched.
 */
export async function guardLocalTurn<T>(
	base: TurnBoxTurnSession,
	run: (session: TurnBoxTurnSession) => Promise<T>,
	options: LocalTurnGuardOptions = {},
): Promise<T | "failed" | "cancelled"> {
	const now = options.now ?? Date.now;
	const silentMs = options.silentMs ?? LOCAL_TURN_SILENT_MS;
	const turnId = base.turn.id;
	let lastAt = now();
	let seen = "";
	let items: readonly SessionItem[] | null = null;
	let messages: Parameters<TurnBoxTurnSession["finalize"]>[2];
	let tool = false;
	let holds = 0;
	let finalized = false;
	let tripped = false;

	const note = (next: readonly SessionItem[]) => {
		items = next;
		tool = toolRunning(next);
		const sig = signature(next);
		if (sig !== seen) {
			seen = sig;
			lastAt = now();
		}
	};

	const guarded = {
		publishProgress: (next: readonly SessionItem[]) => {
			if (tripped) return;
			note(next);
			return base.publishProgress(next);
		},
		checkpoint: async (
			saved: Parameters<TurnBoxTurnSession["checkpoint"]>[0],
			next: readonly SessionItem[],
			failover?: Parameters<TurnBoxTurnSession["checkpoint"]>[2],
		) => {
			if (tripped) return undefined;
			note(next);
			messages = saved as typeof messages;
			return base.checkpoint(saved, next, failover);
		},
		finalize: async (
			state: "completed" | "failed" | "cancelled",
			next: readonly SessionItem[],
			saved?: Parameters<TurnBoxTurnSession["finalize"]>[2],
		) => {
			if (tripped) return "cancelled";
			finalized = true;
			return base.finalize(state, next, saved);
		},
		holdWork: () => {
			holds++;
			let open = true;
			return () => {
				if (!open) return;
				open = false;
				holds--;
				lastAt = now();
			};
		},
	};

	const view = new Proxy(base, {
		get(target, property) {
			if (typeof property === "string" && property in guarded)
				return (guarded as Record<string, unknown>)[property];
			if (property === "adapters")
				return () => {
					const adapters = target.adapters();
					return {
						...adapters,
						checkpointApiTurn: (
							_turn: unknown,
							saved: Parameters<typeof guarded.checkpoint>[0],
							next: readonly SessionItem[],
							failover?: Parameters<typeof guarded.checkpoint>[2],
						) => guarded.checkpoint(saved, next, failover),
						publishApiTurnProgress: async (
							_turn: unknown,
							next: readonly SessionItem[],
						) => {
							guarded.publishProgress(next);
							return 0;
						},
						finalizeApiTurn: (
							_turn: unknown,
							state: "completed" | "failed" | "cancelled",
							next: readonly SessionItem[],
							saved?: Parameters<typeof guarded.finalize>[2],
						) => guarded.finalize(state, next, saved),
					};
				};
			const value = Reflect.get(target, property, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
		set(target, property, value) {
			Reflect.set(target, property, value, target);
			return true;
		},
	}) as TurnBoxTurnSession;

	/** Ends the turn in the store (and for the server, for a registered one). */
	const settle = async (state: "failed" | "cancelled", message: string) => {
		tripped = true;
		let held: readonly SessionItem[] | null = items;
		if (!held)
			held = await within(
				base.history().then((h) => h.items as readonly SessionItem[]),
				5_000,
			).catch(() => []);
		const closed = held.map((item) =>
			(item as { status?: unknown }).status === "inProgress"
				? ({ ...item, status: "failed" } as SessionItem)
				: item,
		);
		const ended =
			state === "failed"
				? [
						...closed,
						{
							kind: "error",
							id: SessionItemId(`${turnId}:ended`),
							message,
						} as SessionItem,
					]
				: closed;
		await within(base.finalize(state, ended, messages), SETTLE_WRITE_MS).catch(
			() => null,
		);
		// The stuck run, if it ever wakes, stops at its next step.
		base.cancelNow();
	};

	liveLocalTurns.add(turnId);
	let ended = false;
	let timer: ReturnType<typeof setInterval> | undefined;
	try {
		type Verdict =
			| { readonly kind: "value"; readonly value: T }
			| { readonly kind: "error"; readonly error: unknown }
			| { readonly kind: "silent" }
			| { readonly kind: "stop-ignored" };
		const body: Promise<Verdict> = run(view).then(
			(value) => ({ kind: "value" as const, value }),
			(error) => ({ kind: "error" as const, error }),
		);
		const watch = new Promise<Verdict>((resolve) => {
			let stoppedAt: number | null = null;
			timer = setInterval(() => {
				if (ended || tripped) return;
				const at = now();
				if (base.wasStopped()) {
					stoppedAt ??= at;
					if (
						at - stoppedAt >=
						(options.stopGraceMs ?? LOCAL_TURN_STOP_GRACE_MS)
					)
						resolve({ kind: "stop-ignored" });
					return;
				}
				if (holds === 0 && !tool && at - lastAt >= silentMs)
					resolve({ kind: "silent" });
			}, options.checkMs ?? LOCAL_TURN_CHECK_MS);
			timer.unref?.();
		});
		const verdict = await Promise.race([body, watch]);
		ended = true;
		if (verdict.kind === "silent") {
			options.onUnsettled?.({ why: "silent" });
			await settle("failed", LOCAL_TURN_SILENT_MESSAGE);
			return "failed";
		}
		if (verdict.kind === "stop-ignored") {
			options.onUnsettled?.({ why: "stop-ignored" });
			await settle("cancelled", "");
			return "cancelled";
		}
		if (verdict.kind === "error") {
			if (verdict.error instanceof TurnBoxLeaseLost) throw verdict.error;
			if (!finalized) {
				options.onUnsettled?.({
					why: "threw",
					errorClass:
						verdict.error instanceof Error ? verdict.error.name : "unknown",
				});
				await settle("failed", LOCAL_TURN_UNSETTLED_MESSAGE);
				return "failed";
			}
			throw verdict.error;
		}
		if (!finalized && !base.wasStopped()) {
			options.onUnsettled?.({ why: "returned" });
			await settle("failed", LOCAL_TURN_UNSETTLED_MESSAGE);
			return "failed";
		}
		if (!finalized) {
			await settle("cancelled", "");
			return "cancelled";
		}
		return verdict.value;
	} finally {
		ended = true;
		clearInterval(timer);
		liveLocalTurns.delete(turnId);
	}
}
