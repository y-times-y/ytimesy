import { router, useLocalSearchParams } from "expo-router";
import { Check } from "lucide-react-native";
import { StyleSheet, View } from "react-native";
import {
	MACHINE_SIZES,
	machineFits,
	machineSpecShort,
} from "#/domain/machine-size";
import { MachineBox } from "@/components/machine-box";
import { Sheet } from "@/components/sheet";
import { Icon, Press, Txt } from "@/components/ui";
import { haptic } from "@/lib/haptics";
import { color, space } from "@/lib/theme";
import { chatFor, useMachineSize } from "@/stores/chat";

/** How large the thread's own machine in the cloud is. */
export default function MachineSheet() {
	const { projectId, chatId } = useLocalSearchParams<{
		projectId: string;
		chatId?: string;
	}>();
	const chat = chatFor(projectId, chatId || null);
	const size = useMachineSize(chat);
	return (
		<Sheet testID="machine-sizes" title="Machine size">
			<View>
				{MACHINE_SIZES.map(({ id, name }) => {
					const selected = id === size;
					// A machine at work only grows.
					const fits = machineFits(id, chatId ? size : null);
					return (
						<Press
							accessibilityLabel={`${name}, ${machineSpecShort(id)}`}
							accessibilityState={{ selected, disabled: !fits }}
							disabled={!fits}
							key={id}
							onPress={() => {
								haptic("select");
								if (!selected) void chat.pickMachine(id);
								router.back();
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
		</Sheet>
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
