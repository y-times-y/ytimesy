import { StyleSheet, TextInput, type TextInputProps } from "react-native";
import { color, radius, space, type } from "@/lib/theme";

/** A one-line text field in a sheet, for names and tokens: nothing is corrected. */
export function Field(props: TextInputProps & { accessibilityLabel: string }) {
	return (
		<TextInput
			autoCapitalize="none"
			autoComplete="off"
			autoCorrect={false}
			keyboardAppearance="dark"
			maxFontSizeMultiplier={1.6}
			placeholderTextColor={color.muted}
			selectionColor={color.link}
			spellCheck={false}
			{...props}
			style={[styles.input, props.style]}
		/>
	);
}

const styles = StyleSheet.create({
	input: {
		backgroundColor: color.raised,
		borderColor: color.line,
		borderCurve: "continuous",
		borderRadius: radius.md,
		borderWidth: 1,
		color: color.text,
		fontSize: type.body.fontSize,
		minHeight: 48,
		paddingHorizontal: space.md,
	},
});
