import { X } from "lucide-react-native";
import { useRef } from "react";
import { StyleSheet } from "react-native";
import Animated, { FadeInDown } from "react-native-reanimated";
import { color, space } from "@/lib/theme";
import { closeUpdateLine, getUpdate, useUpdate } from "@/stores/update";
import { IconButton, Press, Txt } from "./ui";
import { tray } from "./waiting";

/** An update, on top of the message box until it is closed. */
export function UpdateLine() {
	const shown = useUpdate((state) => state.line);
	const restart = useUpdate((state) => state.ready === "restart");
	// Only one that arrives while the person looks moves in.
	const before = useRef(shown).current;
	if (!shown) return null;
	return (
		<Animated.View
			entering={before ? undefined : FadeInDown.duration(180)}
			style={[tray, styles.line]}
			testID="update-line"
		>
			<Txt numberOfLines={1} size="label" style={styles.text} tone="secondary">
				{restart ? "Update ready" : "Update available"}
			</Txt>
			<Press
				hitSlop={{ top: 8, bottom: 8, left: 6 }}
				onPress={getUpdate}
				sink={0.94}
				style={styles.get}
				testID="update-line-get"
			>
				<Txt size="small" style={styles.word} weight="600">
					{restart ? "Restart" : "Update"}
				</Txt>
			</Press>
			<IconButton
				icon={X}
				label="Close"
				onPress={closeUpdateLine}
				size={17}
				testID="update-line-close"
				tint={color.muted}
			/>
		</Animated.View>
	);
}

const styles = StyleSheet.create({
	line: {
		alignItems: "center",
		flexDirection: "row",
		// A queued message's row, and what is tucked away.
		minHeight: 62,
		paddingLeft: space.md + 2,
		paddingRight: space.xs,
	},
	text: { flex: 1 },
	get: {
		backgroundColor: color.attention,
		borderCurve: "continuous",
		borderRadius: 14,
		justifyContent: "center",
		minHeight: 28,
		paddingHorizontal: space.md,
	},
	word: { color: "#ffffff" },
});
