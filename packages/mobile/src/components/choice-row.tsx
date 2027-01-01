import { ScrollView, StyleSheet } from "react-native";
import { haptic } from "@/lib/haptics";
import { color, space } from "@/lib/theme";
import { Press, Txt } from "./ui";

/** One choice among a few names, in a line that scrolls sideways. */
export function ChoiceRow<Value extends string | null>({
	choices,
	value,
	onChange,
}: {
	choices: readonly { readonly value: Value; readonly label: string }[];
	value: Value;
	onChange: (value: Value) => void;
}) {
	return (
		<ScrollView
			contentContainerStyle={styles.row}
			horizontal
			keyboardShouldPersistTaps="handled"
			showsHorizontalScrollIndicator={false}
		>
			{choices.map((choice) => {
				const selected = choice.value === value;
				return (
					<Press
						accessibilityState={{ selected }}
						key={choice.value ?? ""}
						onPress={() => {
							haptic("select");
							onChange(choice.value);
						}}
						style={[styles.choice, selected ? styles.on : null]}
					>
						<Txt
							size="small"
							tone={selected ? "strong" : "secondary"}
							weight="500"
						>
							{choice.label}
						</Txt>
					</Press>
				);
			})}
		</ScrollView>
	);
}

const styles = StyleSheet.create({
	row: { gap: space.sm },
	choice: {
		borderColor: color.line,
		borderRadius: 17,
		borderWidth: 1,
		height: 34,
		justifyContent: "center",
		paddingHorizontal: space.md,
	},
	on: { backgroundColor: color.selected, borderColor: color.faint },
});
