import { Check, ChevronRight, type LucideIcon } from "lucide-react-native";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { haptic } from "@/lib/haptics";
import { color, space } from "@/lib/theme";
import { Icon, Press, Txt } from "./ui";

/** A setting that opens its own screen, with what it is set to now. */
export function SettingRow({
	title,
	value,
	icon,
	drawing,
	onPress,
	testID,
}: {
	title: string;
	value: string;
	icon?: LucideIcon;
	/** In place of an icon. */
	drawing?: ReactNode;
	onPress: () => void;
	testID?: string;
}) {
	return (
		<Press
			accessibilityLabel={value ? `${title}, ${value}` : title}
			onPress={onPress}
			sink={0.985}
			style={styles.row}
			testID={testID}
		>
			<View style={styles.icon}>
				{icon ? <Icon of={icon} size={20} /> : drawing}
			</View>
			<Txt size="row" style={styles.grow}>
				{title}
			</Txt>
			<Txt numberOfLines={1} size="label" tone="muted">
				{value}
			</Txt>
			<Icon of={ChevronRight} size={16} tint={color.muted} />
		</Press>
	);
}

/** One of a few choices that each need a line of explanation. */
export function Choice({
	title,
	detail,
	selected,
	disabled,
	onPress,
}: {
	title: string;
	detail: string;
	selected: boolean;
	disabled?: boolean;
	onPress: () => void;
}) {
	return (
		<Press
			accessibilityLabel={`${title}, ${detail}`}
			accessibilityState={{ selected, disabled }}
			disabled={disabled}
			onPress={() => {
				haptic("select");
				onPress();
			}}
			quietlyDisabled
			sink={0.985}
			style={[styles.row, styles.tall]}
		>
			<View style={styles.grow}>
				<Txt size="row">{title}</Txt>
				<Txt size="small" tone="muted">
					{detail}
				</Txt>
			</View>
			<View style={styles.check}>
				{selected ? <Icon of={Check} tint={color.strong} /> : null}
			</View>
		</Press>
	);
}

const styles = StyleSheet.create({
	row: {
		alignItems: "center",
		borderBottomColor: color.line,
		borderBottomWidth: 1,
		flexDirection: "row",
		gap: space.md,
		minHeight: 54,
	},
	tall: { minHeight: 66, paddingVertical: space.sm + 2 },
	icon: { alignItems: "center", width: 22 },
	grow: { flex: 1 },
	check: { alignItems: "flex-end", width: 22 },
});
