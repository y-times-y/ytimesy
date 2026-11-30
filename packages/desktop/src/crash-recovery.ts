/**
 * What to do when the page's renderer dies. A very long chat can use more
 * memory than the computer has to give, and reloading the same page then
 * crashes the same way, so the first crash reloads (it may be a one-off) and
 * a repeat asks, offering the home page first when memory ran out: the chat
 * is safe in the cloud and can be opened again once the window is up.
 */

export type Crash = { readonly at: number; readonly reason: string };

/** Electron's reasons for a renderer that ran out of memory or was evicted for it. */
const MEMORY_REASONS = new Set(["oom", "memory-eviction"]);

export const REPEAT_WINDOW_MS = 60_000;

export function crashPlan(crashes: readonly Crash[], now: number) {
	const recent = crashes.filter((crash) => now - crash.at < REPEAT_WINDOW_MS);
	if (recent.length < 2) return { action: "reload" as const };
	const memory = recent.some((crash) => MEMORY_REASONS.has(crash.reason));
	return {
		action: "ask" as const,
		memory,
		message: memory ? "This page ran out of memory" : "ytimesy needs to reload",
		detail: memory
			? "A very long chat can need more memory than this computer can give the window. Open the home page instead; your chat is safe in the cloud, and local chats keep their place on this computer."
			: "The window stopped unexpectedly more than once. Your chats are safe: cloud chats keep running, and local chats keep their place on this computer.",
	};
}
