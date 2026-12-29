import { useLayoutEffect, useRef, useState } from "react";

/** Space kept between a menu and the edge of the screen. */
const EDGE = 12;
/** A menu with this much room under its button opens there; its list scrolls. */
const ENOUGH_BELOW = 320;

type MenuPlace = {
	readonly side: "top" | "bottom";
	readonly shift: number;
	/** Height the cookie banner takes at the bottom of the screen (`--consent-banner-height`). */
	readonly banner: string;
};

/** How far a menu at its button moves left to stay on the screen (0 or less). */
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

/** Room a menu leaves at each edge: at the bottom, also the cookie banner's. */
export function menuEdges(banner: string) {
	return {
		top: EDGE,
		left: EDGE,
		right: EDGE,
		bottom: EDGE + (Number.parseFloat(banner) || 0),
	};
}

/** Below the button, unless there is little room there and more above it. */
export function menuSide({
	top,
	bottom,
	viewport,
}: {
	readonly top: number;
	readonly bottom: number;
	readonly viewport: number;
}): MenuPlace["side"] {
	const below = viewport - bottom;
	return below >= ENOUGH_BELOW || below >= top ? "bottom" : "top";
}

/**
 * Where a composer menu opens (the popover's own collision handling is off: it
 * would move a menu that has room below). The button moves while the page
 * settles (a card above the composer, the keyboard), so its place is read each
 * frame while the menu is open.
 */
export function useMenuPlace(open: boolean, widest: number) {
	const trigger = useRef<HTMLButtonElement>(null);
	const [place, setPlace] = useState<MenuPlace>({
		side: "bottom",
		shift: 0,
		banner: "",
	});
	useLayoutEffect(() => {
		if (!open) return;
		let frame = 0;
		const read = () => {
			frame = requestAnimationFrame(read);
			const box = trigger.current?.getBoundingClientRect();
			if (!box) return;
			const { clientWidth, clientHeight } = document.documentElement;
			const banner = document.documentElement.style.getPropertyValue(
				"--consent-banner-height",
			);
			const side = menuSide({
				top: box.top,
				bottom: box.bottom,
				viewport: clientHeight - (Number.parseFloat(banner) || 0),
			});
			const shift = menuShift({
				left: box.left,
				width: Math.min(widest, clientWidth - 2 * EDGE),
				viewport: clientWidth,
			});
			setPlace((last) =>
				last.side === side && last.shift === shift && last.banner === banner
					? last
					: { side, shift, banner },
			);
		};
		read();
		return () => cancelAnimationFrame(frame);
	}, [open, widest]);
	return {
		trigger,
		side: place.side,
		shift: place.shift,
		edges: menuEdges(place.banner),
	};
}
