/**
 * While the app replaces the computer's Claude Code file (npm and Homebrew
 * swap it in place, so for a second or two there is none), nothing here starts
 * it: a turn that begins then waits, instead of failing with "not found".
 */
let held: { readonly released: Promise<void>; release: () => void } | null =
	null;

export function holdClaudeStarts(on: boolean) {
	if (!on) {
		held?.release();
		held = null;
		return;
	}
	if (held) return;
	let release = () => {};
	const released = new Promise<void>((resolve) => {
		release = resolve;
	});
	held = { released, release };
}

export const claudeStartsHeld = () => held !== null;

/** Bounded: a release that never comes (the app died) must not hold a chat. */
export async function untilClaudeMayStart(maxMs = 60_000): Promise<void> {
	if (!held) return;
	let timer: ReturnType<typeof setTimeout> | undefined;
	await Promise.race([
		held.released,
		new Promise<void>((resolve) => {
			timer = setTimeout(resolve, maxMs);
		}),
	]);
	clearTimeout(timer);
}
