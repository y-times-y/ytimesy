import type { MachineSizeId } from "./machine-size";

/** A machine drawn as boxes: 1, 2, 4, then 8 of them. Across, deep, high. */
const BOXES: Record<MachineSizeId, readonly [number, number, number]> = {
	small: [1, 1, 1],
	medium: [1, 1, 2],
	large: [2, 2, 1],
	"extra-large": [2, 2, 2],
};
const UNIT = 5.6;
const TILT = Math.cos(Math.PI / 6);
/** Each face is drawn a little smaller, so the boxes read one by one. */
const SHRINK = 0.93;
/** The light falls from above, as on the Y mark. */
const LIGHT = { top: 1, left: 0.6, right: 0.32 } as const;

type Corner = readonly [number, number, number];

export type MachineBoxFace = {
	/** An SVG polygon's points, in a 24 by 24 drawing. */
	readonly points: string;
	readonly opacity: number;
};

const flat = ([x, y, z]: Corner) =>
	[(x - y) * TILT * UNIT, ((x + y) / 2 - z) * UNIT] as const;
const upTo = (count: number) => Array.from({ length: count }, (_, at) => at);

function draw(size: MachineSizeId): readonly MachineBoxFace[] {
	const [across, deep, high] = BOXES[size];
	// The drawing's middle on the page: that of the block it fills.
	const [left, top] = flat([across / 2, deep / 2, high / 2]);
	const face = (corners: readonly Corner[], opacity: number) => {
		const flatCorners = corners.map(flat);
		const middle = (axis: 0 | 1) =>
			flatCorners.reduce((sum, at) => sum + at[axis], 0) / corners.length;
		const [x, y] = [middle(0), middle(1)];
		return {
			opacity,
			points: flatCorners
				.map(([px, py]) =>
					[12 - left + x + (px - x) * SHRINK, 12 - top + y + (py - y) * SHRINK]
						.map((value) => value.toFixed(2))
						.join(","),
				)
				.join(" "),
		};
	};
	return [
		...upTo(across).flatMap((x) =>
			upTo(deep).map((y) =>
				face(
					[
						[x, y, high],
						[x + 1, y, high],
						[x + 1, y + 1, high],
						[x, y + 1, high],
					],
					LIGHT.top,
				),
			),
		),
		...upTo(across).flatMap((x) =>
			upTo(high).map((z) =>
				face(
					[
						[x, deep, z],
						[x + 1, deep, z],
						[x + 1, deep, z + 1],
						[x, deep, z + 1],
					],
					LIGHT.left,
				),
			),
		),
		...upTo(deep).flatMap((y) =>
			upTo(high).map((z) =>
				face(
					[
						[across, y, z],
						[across, y + 1, z],
						[across, y + 1, z + 1],
						[across, y, z + 1],
					],
					LIGHT.right,
				),
			),
		),
	];
}

export const MACHINE_BOX_FACES: Record<
	MachineSizeId,
	readonly MachineBoxFace[]
> = {
	small: draw("small"),
	medium: draw("medium"),
	large: draw("large"),
	"extra-large": draw("extra-large"),
};

/** Room cut from each side where the icon stands small and alone: one box would be a speck. */
const CLOSE: Record<MachineSizeId, number> = {
	small: 6,
	medium: 3.5,
	large: 0,
	"extra-large": 0,
};

export function machineBoxView(size: MachineSizeId, close = false) {
	const cut = close ? CLOSE[size] : 0;
	return `${cut} ${cut} ${24 - 2 * cut} ${24 - 2 * cut}`;
}
