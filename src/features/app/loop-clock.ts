import { onWindowSeen, windowSeen } from "./window-seen";

/**
 * The app's endless animations cost a redraw of the whole window on every
 * frame of the screen (120 a second on many Macs). Two rules for all of them,
 * a person's styles included:
 *
 * - Nobody can see the window: they stand still where they are, and go on from
 *   there when it is back. Short animations (a dialog opening) run to their end.
 * - The small working signs (below) step together 30 times a second on one
 *   clock, which looks the same at their size and speed.
 *
 * Without this script the animations simply run as the styles say.
 */
export const CLOCKED_LOOPS: ReadonlySet<string> = new Set([
	"y2-mark-run",
	"session-shimmer",
	"t-matrix-wave",
]);
const STEP_MS = 1000 / 30;

const isLoop = (animation: Animation) =>
	animation instanceof CSSAnimation &&
	animation.effect?.getComputedTiming().iterations === Number.POSITIVE_INFINITY;

export function startLoopClock(doc: Document = document) {
	if (typeof CSSAnimation === "undefined" || !doc.getAnimations)
		return () => undefined;
	/** Paused for good and moved by the clock. */
	const clocked = new Set<Animation>();
	/** Paused only while nobody can see the window. */
	const still = new Set<Animation>();
	let timer: ReturnType<typeof setInterval> | undefined;
	let last = 0;
	let seen = windowSeen(doc);

	const step = () => {
		const now = performance.now();
		const passed = now - last;
		last = now;
		// All reads before the first write: a read after a write makes the browser
		// work out the page's styles again, once for every sign.
		const next: [Animation, number][] = [];
		for (const animation of clocked) {
			// Its element is gone, or the style no longer animates it.
			if (animation.playState === "idle") clocked.delete(animation);
			else next.push([animation, Number(animation.currentTime ?? 0) + passed]);
		}
		for (const [animation, time] of next) animation.currentTime = time;
		run();
	};
	const run = () => {
		const wanted = seen && clocked.size > 0;
		if (wanted && timer === undefined) {
			last = performance.now();
			timer = setInterval(step, STEP_MS);
		} else if (!wanted && timer !== undefined) {
			clearInterval(timer);
			timer = undefined;
		}
	};
	const take = (animation: Animation) => {
		if (!isLoop(animation) || animation.playState !== "running") return;
		if (CLOCKED_LOOPS.has((animation as CSSAnimation).animationName))
			clocked.add(animation);
		else if (!seen) still.add(animation);
		else return;
		animation.pause();
	};
	const takeAll = () => {
		for (const animation of doc.getAnimations()) take(animation);
		run();
	};
	const onStart = (event: AnimationEvent) => {
		if (!(event.target instanceof Element)) return;
		if (seen && !CLOCKED_LOOPS.has(event.animationName)) return;
		for (const animation of event.target.getAnimations({
			subtree: event.pseudoElement !== "",
		}))
			take(animation);
		run();
	};
	doc.addEventListener("animationstart", onStart, true);
	const stopSeen = onWindowSeen((now) => {
		seen = now;
		if (seen) {
			for (const animation of still)
				if (animation.playState === "paused") animation.play();
			still.clear();
			run();
		} else takeAll();
	}, doc);
	takeAll();
	return () => {
		doc.removeEventListener("animationstart", onStart, true);
		stopSeen();
		if (timer !== undefined) clearInterval(timer);
		for (const animation of [...clocked, ...still])
			if (animation.playState === "paused") animation.play();
	};
}
