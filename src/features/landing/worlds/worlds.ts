import type { Reveal } from "./reveal";

/** The front page's worlds: the app's own looks (mod-looks/), what is asked for each, and how it opens. */
export const WORLDS = [
	{
		id: "planets",
		name: "Planets",
		ask: "Fly me past giant planets",
		reveal: "dots",
	},
	{
		id: "manga",
		name: "Manga",
		ask: "Turn it into a manga page",
		reveal: "slashes",
	},
	{
		id: "golden-plain",
		name: "Golden plain",
		ask: "Give me a slow summer evening",
		reveal: "sun",
	},
	{
		id: "pixel-village",
		name: "Pixel village",
		ask: "Make it a 16-bit village",
		reveal: "pixels",
	},
	{
		id: "woodblock-sea",
		name: "Woodblock sea",
		ask: "Print it like an old woodblock",
		reveal: "wave",
	},
	{
		id: "blue-mountains",
		name: "Blue mountains",
		ask: "Fly over mountains, all in one blue",
		reveal: "dither",
	},
] as const satisfies readonly {
	id: string;
	name: string;
	ask: string;
	reveal: Reveal;
}[];

export type World = (typeof WORLDS)[number];

/** The app's own look: the page as it is without a world over it. */
export const CLASSIC = {
	id: "classic",
	name: "Classic",
	ask: "Back to the classic look",
} as const;
