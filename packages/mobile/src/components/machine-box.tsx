import { memo } from "react";
import Svg, { Polygon } from "react-native-svg";
import { MACHINE_BOX_FACES, machineBoxView } from "#/domain/machine-box";
import type { MachineSizeId } from "#/domain/machine-size";
import { color } from "@/lib/theme";

/** A machine drawn as boxes: the larger it is, the more of them. */
export const MachineBox = memo(function MachineBox({
	of,
	size,
	close,
}: {
	of: MachineSizeId;
	size: number;
	/** Small and alone: drawn nearer, so one box is no speck. */
	close?: boolean;
}) {
	return (
		<Svg height={size} viewBox={machineBoxView(of, close)} width={size}>
			{MACHINE_BOX_FACES[of].map(({ points, opacity }) => (
				<Polygon
					fill={color.strong}
					fillOpacity={opacity}
					key={points}
					points={points}
				/>
			))}
		</Svg>
	);
});
