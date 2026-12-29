import type { SessionItem } from "./session-item";

/**
 * What is known of a model request that got no answer: its connection failed,
 * nothing came back in time, the provider refused it for now, or this computer
 * was measured not to reach the provider.
 */
export type RetryReason = "connection" | "no-answer" | "busy" | "unreachable";

/** What the agent does while nothing of it can be shown yet: it thinks, writes a call, or asks the model again. */
export type LiveStep = {
	readonly doing: "thinking" | "command" | "call" | "retrying" | "connecting";
	/** Why the model is asked again. */
	readonly why?: RetryReason;
	/** The person's tool servers Claude Code still connects to, as it names them. */
	readonly servers?: readonly string[];
	/** The connection is a cloud computer's, not the person's. */
	readonly cloud?: true;
	/** Asked by our own agent, whose model can be any provider's; absent for Claude Code. */
	readonly ownAgent?: true;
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
		// One an interrupted turn left behind is not this turn's.
		if (item?.kind === "userMessage" && !item.queued) return null;
	}
	return null;
}

/** `now` is null before the page has a clock (the server's render). */
export function liveStepLabel(step: LiveStep, now: number | null): string {
	if (step.doing === "retrying") {
		const who = step.ownAgent ? "the model" : "Claude";
		if (step.why === "busy")
			return `${step.ownAgent ? "The model" : who} is busy, retrying`;
		if (step.why === "no-answer") return `No answer from ${who} yet, retrying`;
		if (step.why === "unreachable") return `Can't reach ${who}, still trying`;
		return step.cloud || step.ownAgent
			? `Connection to ${who} dropped, retrying`
			: "Connection dropped, retrying";
	}
	if (step.doing === "connecting") {
		const [first = "your tools", second, ...more] = step.servers ?? [];
		if (!second) return `Connecting to ${first}`;
		return more.length
			? `Connecting to ${first} and ${more.length + 1} more`
			: `Connecting to ${first} and ${second}`;
	}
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
