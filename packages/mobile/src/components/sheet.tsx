import type { ReactNode } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { space } from "@/lib/theme";
import { column } from "@/lib/wide";
import { Txt } from "./ui";

/** A sheet's title over its scrolling content. */
export function Sheet({
	title,
	children,
	typing,
	testID,
}: {
	title: string;
	children: ReactNode;
	/** It holds a text field, which stays above the keyboard. */
	typing?: boolean;
	testID?: string;
}) {
	const insets = useSafeAreaInsets();
	const Scroll = typing ? KeyboardAwareScrollView : ScrollView;
	return (
		<Scroll
			contentContainerStyle={[
				styles.content,
				column,
				{ paddingBottom: insets.bottom + space.xl },
			]}
			keyboardShouldPersistTaps="handled"
			testID={testID}
		>
			<View accessibilityRole="header">
				<Txt
					ellipsizeMode="middle"
					numberOfLines={2}
					size="title"
					tone="strong"
				>
					{title}
				</Txt>
			</View>
			{children}
		</Scroll>
	);
}

const styles = StyleSheet.create({
	content: {
		gap: space.lg,
		paddingHorizontal: space.lg,
		paddingTop: space.xl + space.xs,
	},
});
