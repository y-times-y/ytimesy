/** Pictures a second of a scene behind the app: while the person uses the window, and otherwise. */
export const SCENE_PACE = { used: 60, resting: 30 } as const;
const REST_AFTER_MS = 60_000;
const TOUCHES = ["pointermove", "pointerdown", "keydown", "wheel"] as const;

/**
 * Calls back at once and on each change. The window rests when another one is
 * in front, or when nobody touched it for a minute.
 */
export function onScenePace(
	listener: (pace: number) => void,
	view: Window = window,
) {
	let touched = Date.now();
	let last = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const check = () => {
		clearTimeout(timer);
		const left = touched + REST_AFTER_MS - Date.now();
		const used = left > 0 && view.document.hasFocus();
		if (used) timer = setTimeout(check, left);
		const pace = used ? SCENE_PACE.used : SCENE_PACE.resting;
		if (pace === last) return;
		last = pace;
		listener(pace);
	};
	const touch = () => {
		touched = Date.now();
		// While in use the timer looks again by itself: a moving pointer costs nothing.
		if (last !== SCENE_PACE.used) check();
	};
	// A click into a mod's page blurs the window too: only then does the document know who has the focus.
	const blur = () => {
		clearTimeout(timer);
		timer = setTimeout(check, 0);
	};
	const options = { capture: true, passive: true };
	for (const name of TOUCHES) view.addEventListener(name, touch, options);
	view.addEventListener("focus", touch);
	view.addEventListener("blur", blur);
	check();
	return () => {
		clearTimeout(timer);
		for (const name of TOUCHES) view.removeEventListener(name, touch, options);
		view.removeEventListener("focus", touch);
		view.removeEventListener("blur", blur);
	};
}
