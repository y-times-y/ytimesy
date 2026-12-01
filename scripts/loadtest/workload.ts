// The load test's workload shape: pure functions (no I/O, seeded randomness),
// so the shape is unit-tested and a run is repeatable from its seed.
//
// Every number below is either measured in production (marked "measured") or
// an assumption (marked "assumed") that the results file repeats.
import {
	chatWindowMs,
	dutyWindowMs,
	progressWindowMs,
} from "../../src/server/services/turn-progress-writer";

export type Rng = () => number;

/** mulberry32: a small seeded generator, so a run can be repeated. */
export function mulberry32(seed: number): Rng {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

export function logUniform(rng: Rng, min: number, max: number) {
	return Math.exp(Math.log(min) + rng() * (Math.log(max) - Math.log(min)));
}

/** Standard normal from two uniforms (Box-Muller). */
function normal(rng: Rng) {
	const u = Math.max(rng(), 1e-12);
	return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

/**
 * Chat sizes in items. Measured: most chats hold 100 to 2,000 items; a few
 * are 7,000 items / 13 MB (the Super agent chat is 6,988 items). The shares
 * between those are assumed: 85% ordinary, 12% long, 3% the biggest kind.
 */
export const CHAT_MIX = { ordinary: 0.85, long: 0.12, biggest: 0.03 } as const;
export const BIGGEST_CHAT_ITEMS = 7_000;

/**
 * `scale` shrinks the ordinary and long chats (a short run on a laptop); the
 * biggest chats keep their production size, since they are what a whole-chat
 * write costs most on.
 */
export function chatItemCount(rng: Rng, scale = 1): number {
	const pick = rng();
	if (pick >= CHAT_MIX.ordinary + CHAT_MIX.long) return BIGGEST_CHAT_ITEMS;
	const raw =
		pick < CHAT_MIX.ordinary
			? logUniform(rng, 100, 2_000)
			: 2_000 + rng() * 2_000;
	return Math.max(12, Math.round(raw * scale));
}

export type ItemKind =
	| "userMessage"
	| "agentMessage"
	| "dynamicToolCall"
	| "canvas";

/**
 * The kind of the n-th item of a seeded chat: a repeating pattern of 50 items,
 * 10% user messages, 2% canvases, 54% tool calls, 34% agent text. Measured:
 * tool calls are 34 to 85% of a big chat's bytes, canvases 0 to 52%.
 */
export function itemKindAt(n: number): ItemKind {
	const slot = n % 50;
	if (slot % 10 === 0) return "userMessage";
	if (slot === 7) return "canvas";
	return slot % 2 === 1 ? "dynamicToolCall" : "agentMessage";
}

/** Payload bytes per item kind. Measured: items about 2 KB, some canvases 24 KB. */
export const ITEM_BYTES: Record<ItemKind, number> = {
	userMessage: 300,
	agentMessage: 1_000,
	dynamicToolCall: 2_200,
	canvas: 24_000,
};

export function chatBytes(items: number): number {
	let total = 0;
	for (let n = 0; n < items; n++) total += ITEM_BYTES[itemKindAt(n)];
	return total;
}

/** Items per chat (the seeded chat sizes of one user) and the whole fleet's. */
export function userChatSizes(
	rng: Rng,
	chats: number,
	scale: number,
): number[] {
	return Array.from({ length: chats }, () => chatItemCount(rng, scale));
}

/**
 * How busy a user's turn slots are. Measured: about 26 turn-hours a day
 * across the owner's agents, an average of 1.08 turns at a time over 24 h.
 * `peak` (assumed 1.5) is how much busier the loaded hour is than the daily
 * average; `slots` is the turns the user may run at once. Result in (0, 1].
 */
export function dutyCycle(input: {
	readonly turnHoursPerDay: number;
	readonly slots: number;
	readonly peak: number;
}): number {
	const average = input.turnHoursPerDay / 24;
	return Math.min(1, Math.max(0.01, (average * input.peak) / input.slots));
}

/**
 * One turn's length. Measured over two days: 428 + 522 Claude Code turns
 * took 53 turn-hours (about 3.3 minutes each) and 40 API turns 2.2 hours
 * (3.3 minutes). Lognormal around `medianMs` (sigma 0.8), clamped.
 */
export function turnDurationMs(rng: Rng, medianMs: number): number {
	const value = medianMs * Math.exp(0.8 * normal(rng));
	return Math.round(
		Math.min(Math.max(value, medianMs / 6), medianMs * 8, 30 * 60_000),
	);
}

/** The pause between a slot's turns so the slot is busy `duty` of the time (exponential). */
export function idleGapMs(rng: Rng, busyMs: number, duty: number): number {
	if (duty >= 1) return 0;
	const mean = (busyMs * (1 - duty)) / duty;
	return Math.round(-Math.log(Math.max(rng(), 1e-12)) * mean);
}

export type StepPlan = {
	/** Model streaming: progress writes run at their paced interval. */
	readonly streamMs: number;
	/** Tools running: only heartbeats. */
	readonly toolMs: number;
	/** Items this step adds to the turn (agent text, a tool call, its result). */
	readonly items: number;
};

export type TurnPlan = {
	readonly durationMs: number;
	readonly steps: readonly StepPlan[];
};

/**
 * A turn is a series of model steps (assumed 18 s each), each ending in a
 * checkpoint ("checkpoints per model call"); streaming takes `streamShare`
 * (assumed 40%) of a step, tools the rest.
 */
export function planTurn(
	rng: Rng,
	input: {
		readonly medianMs: number;
		readonly stepMs?: number;
		readonly streamShare?: number;
	},
): TurnPlan {
	const durationMs = turnDurationMs(rng, input.medianMs);
	const stepMs = input.stepMs ?? 18_000;
	const share = input.streamShare ?? 0.4;
	const count = Math.max(1, Math.round(durationMs / stepMs));
	const each = durationMs / count;
	return {
		durationMs,
		steps: Array.from({ length: count }, () => ({
			streamMs: Math.round(each * share),
			toolMs: Math.round(each * (1 - share)),
			items: 3,
		})),
	};
}

/**
 * The gap between a turn's progress writes, from the production writer
 * (turn-progress-writer.ts, imported not copied): the window grows with the
 * snapshot, with the stored chat (only when the write carries the whole
 * chat) and with how long recent writes took.
 */
export function progressIntervalMs(input: {
	readonly snapshotBytes: number;
	readonly chatBytes: number;
	readonly writeMs: number;
	/** The tail writes only the turn's own items, so the chat's size no longer widens the window. */
	readonly tail: boolean;
}): number {
	return Math.max(
		progressWindowMs(input.snapshotBytes),
		input.tail ? 0 : chatWindowMs(input.chatBytes),
		dutyWindowMs(input.writeMs),
	);
}

/** The runner box's lease heartbeat (docs/scale-100-power-users.md: beat 20 s). */
export const HEARTBEAT_MS = 20_000;

/**
 * The model history one checkpoint rewrites (api_turn.messages): measured
 * 3.3 MB on the biggest chat, so about 1.5 KB per message and a message
 * for each 0.45 item, capped at 2,200 messages.
 */
export function historyMessages(chatItems: number): number {
	return Math.min(2_200, Math.round(chatItems * 0.45));
}
export const MESSAGE_BYTES = 1_500;
