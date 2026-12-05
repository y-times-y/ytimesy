import type { CodexUsage } from "./codex-usage";
import type { SessionItem } from "./session-item";

/** The estimate: about this many characters of text per token. */
export const ESTIMATED_CHARS_PER_TOKEN = 3.5;
/** The system prompt and tool definitions a turn sends beside the conversation. */
export const CONTEXT_OVERHEAD_TOKENS = 12_000;

/**
 * A model's standard window when neither the catalog nor the run names one:
 * the maker's standard size by family. Extended windows come from the route
 * (the catalog's choice or the window a run reports), never from here.
 */
export function fallbackContextWindow(modelId: string | undefined): number {
	const id = (modelId ?? "").toLowerCase();
	if (/grok/.test(id)) return 256_000;
	if (/gpt|codex|o\d/.test(id)) return 400_000;
	return 200_000;
}

export type ContextReading =
	| { readonly kind: "empty" }
	| {
			readonly kind: "reading";
			readonly used: number;
			readonly window: number;
			readonly percent: number;
			/** Counted by us from what is sent, not reported by the runner. */
			readonly estimated: boolean;
	  };

const SKIPPED_KEYS = new Set([
	"id",
	"kind",
	"status",
	"contextUsage",
	"apiUsage",
]);

/** Characters a turn sends for one item: its text-like fields (capped). */
function itemChars(item: SessionItem) {
	if (item.kind === "reasoning" || item.kind === "modelSwitch") return 0;
	let chars = 0;
	for (const [key, value] of Object.entries(item)) {
		if (SKIPPED_KEYS.has(key) || value === null || value === undefined)
			continue;
		if (typeof value === "string") chars += value.length;
		else if (typeof value === "object") chars += JSON.stringify(value).length;
	}
	return Math.min(chars, 200_000);
}

function tokensOf(items: readonly SessionItem[]) {
	return Math.ceil(
		items.reduce((total, item) => total + itemChars(item), 0) /
			ESTIMATED_CHARS_PER_TOKEN,
	);
}

/**
 * How full the context is, always with a value for a chat that has messages:
 * the runner's own measure of the last turn that has one, plus an estimate of
 * what came after it; without any measure, an estimate of the whole
 * conversation. The window is the catalog's (or the run's), else the model
 * family's standard size. Compaction needs no special case: the runner reads
 * the window again afterwards, and the newest measure wins.
 */
export function contextReading(input: {
	readonly items: readonly SessionItem[];
	/** The window of the picked model and route, from the catalog. */
	readonly capacity?: number;
	readonly modelId?: string;
	/** A reading the server holds for the chat (Codex), when the items carry none. */
	readonly serverContext?: CodexUsage["context"];
}): ContextReading {
	const { items } = input;
	if (!items.some((item) => item.kind === "userMessage"))
		return { kind: "empty" };
	let measuredAt = -1;
	for (let index = items.length - 1; index >= 0; index--) {
		const item = items[index];
		if (
			item?.kind === "userMessage" &&
			item.contextUsage?.context?.last.totalTokens !== undefined
		) {
			measuredAt = index;
			break;
		}
	}
	const measured =
		measuredAt >= 0
			? (
					items[measuredAt] as {
						contextUsage: { context: NonNullable<CodexUsage["context"]> };
					}
				).contextUsage.context
			: (input.serverContext ?? null);
	let used: number;
	let estimated: boolean;
	if (measured) {
		// The turn that was measured includes its own replies; only later turns are new.
		const nextTurn =
			measuredAt >= 0
				? items.findIndex(
						(item, index) => index > measuredAt && item.kind === "userMessage",
					)
				: -1;
		const tail = nextTurn >= 0 ? tokensOf(items.slice(nextTurn)) : 0;
		used = measured.last.totalTokens + tail;
		estimated = tail > 0;
	} else {
		used = CONTEXT_OVERHEAD_TOKENS + tokensOf(items);
		estimated = true;
	}
	const window =
		input.capacity ??
		measured?.modelContextWindow ??
		fallbackContextWindow(input.modelId);
	return {
		kind: "reading",
		used,
		window,
		percent: Math.min(100, (used / window) * 100),
		estimated,
	};
}
