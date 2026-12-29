/** The front page's worlds: the app's own looks (mod-looks/) and what is asked for each. */
export const WORLDS = [
	{
		id: "planets",
		name: "Planets",
		ask: "Fly me past giant planets",
	},
	{
		id: "manga",
		name: "Manga",
		ask: "Turn it into a manga page",
	},
	{
		id: "golden-plain",
		name: "Golden plain",
		ask: "Give me a slow summer evening",
	},
	{
		id: "pixel-village",
		name: "Pixel village",
		ask: "Make it a 16-bit village",
	},
	{
		id: "woodblock-sea",
		name: "Woodblock sea",
		ask: "Print it like an old woodblock",
	},
	{
		id: "blue-mountains",
		name: "Blue mountains",
		ask: "Fly over mountains, all in one blue",
	},
] as const satisfies readonly {
	id: string;
	name: string;
	ask: string;
}[];

export type World = (typeof WORLDS)[number];
