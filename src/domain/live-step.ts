import type { SessionItem } from "./session-item";

/** What the agent does while nothing of it can be shown yet: it thinks, or writes a call. */
export type LiveStep = {
	readonly doing: "thinking" | "command" | "call";
	/** On the clock of the computer that runs the agent. */
	readonly startedAt: number;
	/** Lines written so far. */
	readonly lines?: number;
};

/** Shorter than this is no wait: no seconds flash by. */
const SHOWN_AFTER_SECONDS = 3;

export function liveStepOf(items: readonly SessionItem[]): LiveStep | null {
	for (let index = items.length - 1; index >= 0; index--) {
		const item = items[index];
		if (item?.kind === "reasoning" && item.step) return item.step;
	}
	return null;
}

/** `now` is null before the page has a clock (the server's render). */
export function liveStepLabel(step: LiveStep, now: number | null): string {
	if (step.doing !== "thinking") {
		const what = step.doing === "command" ? "Writing a command" : "Writing";
		return step.lines && step.lines > 1 ? `${what}, ${step.lines} lines` : what;
	}
	const seconds = now === null ? 0 : Math.floor((now - step.startedAt) / 1000);
	if (seconds < SHOWN_AFTER_SECONDS) return "Thinking";
	return seconds < 60
		? `Thinking, ${seconds}s`
		: `Thinking, ${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
