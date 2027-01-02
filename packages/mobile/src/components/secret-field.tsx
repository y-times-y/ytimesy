import { Eye, EyeOff } from "lucide-react-native";
import { useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import { color, radius, space, type } from "@/lib/theme";
import { IconButton } from "./ui";

/** A value hidden as it is typed, until the person asks to see it. */
export function SecretField({
	label,
	value,
	onChange,
	placeholder,
	disabled,
	testID,
}: {
	label: string;
	value: string;
	onChange: (value: string) => void;
	placeholder: string;
	disabled?: boolean;
	testID?: string;
}) {
	const [visible, setVisible] = useState(false);
	return (
		<View style={styles.field}>
			<TextInput
				accessibilityLabel={label}
				autoCapitalize="none"
				autoComplete="off"
				autoCorrect={false}
				editable={!disabled}
				keyboardAppearance="dark"
				maxFontSizeMultiplier={1.6}
				onChangeText={onChange}
				placeholder={placeholder}
				placeholderTextColor={color.muted}
				secureTextEntry={!visible}
				style={styles.input}
				testID={testID}
				value={value}
			/>
			<IconButton
				icon={visible ? EyeOff : Eye}
				label={visible ? "Hide value" : "Show value"}
				onPress={() => setVisible(!visible)}
				size={18}
				tint={color.muted}
			/>
		</View>
	);
}

const styles = StyleSheet.create({
	field: {
		alignItems: "center",
		backgroundColor: color.code,
		borderColor: color.line,
		borderCurve: "continuous",
		borderRadius: radius.md,
		borderWidth: 1,
		flexDirection: "row",
		paddingRight: space.xs,
	},
	input: {
		...type.code,
		color: color.text,
		flex: 1,
		minHeight: 46,
		paddingHorizontal: space.md,
	},
});
