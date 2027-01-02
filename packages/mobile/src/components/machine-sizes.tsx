import { Check } from "lucide-react-native";
import { StyleSheet, View } from "react-native";
import {
	MACHINE_SIZES,
	type MachineSizeId,
	machineFits,
	machineSpecShort,
} from "#/domain/machine-size";
import { haptic } from "@/lib/haptics";
import { color, space } from "@/lib/theme";
import { MachineBox } from "./machine-box";
import { Icon, Press, Txt } from "./ui";

/** The sizes a machine in the cloud comes in, one of them picked. */
export function MachineSizes({
	size,
	atLeast = null,
	onPick,
}: {
	size: MachineSizeId | null;
	/** A machine at work only grows. */
	atLeast?: MachineSizeId | null;
	onPick: (size: MachineSizeId) => void;
}) {
	return (
		<View>
			{MACHINE_SIZES.map(({ id, name }) => {
				const selected = id === size;
				const fits = machineFits(id, atLeast);
				return (
					<Press
						accessibilityLabel={`${name}, ${machineSpecShort(id)}`}
						accessibilityState={{ selected, disabled: !fits }}
						disabled={!fits}
						key={id}
						onPress={() => {
							haptic("select");
							onPick(id);
						}}
						style={[styles.row, fits ? null : styles.off]}
						testID={`machine-${id}`}
					>
						<MachineBox of={id} size={32} />
						<Txt
							size="row"
							style={styles.grow}
							tone={selected ? "strong" : "text"}
							weight={selected ? "600" : undefined}
						>
							{name}
						</Txt>
						<Txt size="small" tone="secondary">
							{machineSpecShort(id)}
						</Txt>
						<View style={styles.check}>
							{selected ? <Icon of={Check} tint={color.strong} /> : null}
						</View>
					</Press>
				);
			})}
		</View>
	);
}

const styles = StyleSheet.create({
	row: {
		alignItems: "center",
		flexDirection: "row",
		gap: space.md,
		minHeight: 60,
	},
	off: { opacity: 0.35 },
	grow: { flex: 1 },
	check: { alignItems: "flex-end", width: 22 },
});
