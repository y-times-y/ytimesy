/**
 * The layout follows the window's size, never the device or how it is held:
 * an iPad in a split, an opened iPhone Duo and an Android tablet all change it
 * while the app runs.
 */

/** Narrower than this, the sidebar would leave a thread less than a phone has. */
const WIDE = 740;
/** Lower than this is a phone on its side, which has no height to give away. */
const TALL = 500;

export const isWide = (width: number, height: number) =>
	width >= WIDE && height >= TALL;

/** The sidebar's width beside a thread. */
export const SIDE_WIDTH = 320;

/** Text and controls stop growing here and stand in the middle. */
export const column = {
	alignSelf: "center",
	maxWidth: 760,
	width: "100%",
} as const;
