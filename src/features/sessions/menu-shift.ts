import { useLayoutEffect, useRef, useState } from "react";

/** Space kept between a menu and the edge of the screen. */
const EDGE = 12;

/** How far a menu under its button moves left to stay on the screen (0 or less). */
export function menuShift({
	left,
	width,
	viewport,
}: {
	readonly left: number;
	readonly width: number;
	readonly viewport: number;
}) {
	return Math.min(0, Math.max(EDGE - left, viewport - EDGE - width - left));
}

/**
 * For a menu that always opens below its button (the popover's own collision
 * handling, which would also flip it above, is off): the button's ref and the
 * offset that keeps the menu on a narrow screen.
 */
export function useMenuShift(open: boolean, widest: number) {
	const trigger = useRef<HTMLButtonElement>(null);
	const [shift, setShift] = useState(0);
	useLayoutEffect(() => {
		if (!open) return;
		const place = () => {
			const viewport = document.documentElement.clientWidth;
			setShift(
				menuShift({
					left: trigger.current?.getBoundingClientRect().left ?? 0,
					width: Math.min(widest, viewport - 2 * EDGE),
					viewport,
				}),
			);
		};
		place();
		window.addEventListener("resize", place);
		return () => window.removeEventListener("resize", place);
	}, [open, widest]);
	return { trigger, shift };
}
