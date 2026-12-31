import { PanelLeft } from "lucide-react-native";
import { createContext, type ReactNode, useContext } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, {
	type SharedValue,
	useAnimatedStyle,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { sectionOf } from "@/lib/chats";
import { color, space } from "@/lib/theme";
import { isWide } from "@/lib/wide";
import { useApp } from "@/stores/app";
import { openSidebar, useHere } from "@/stores/here";
import { IconButton } from "./ui";

/** How far the sidebar is open, 0 to 1. */
export const SidebarProgress = createContext<SharedValue<number> | null>(null);

/** The top of the home screen: the sidebar's button, a title, actions. */
export function Bar({
	children,
	actions,
}: {
	children?: ReactNode;
	actions?: ReactNode;
}) {
	const insets = useSafeAreaInsets();
	const { width, height } = useWindowDimensions();
	const progress = useContext(SidebarProgress);
	// Beside the open sidebar its button has nothing to do: it leaves.
	const leaving = useAnimatedStyle(() => ({
		opacity: 1 - Math.min((progress?.value ?? 0) * 2, 1),
	}));
	const here = useHere((state) => state.chatId);
	const waiting = useApp(({ chats }) =>
		chats.some(
			(chat) =>
				!chat.role && chat.id !== here && sectionOf(chat) === "needs-you",
		),
	);
	return (
		<View style={[styles.bar, { paddingTop: insets.top }]}>
			<View style={styles.side}>
				{isWide(width, height) ? null : (
					<Animated.View style={[styles.round, leaving]}>
						<IconButton
							icon={PanelLeft}
							label={
								waiting ? "Open sidebar, threads need you" : "Open sidebar"
							}
							onPress={openSidebar}
							size={20}
							testID="open-sidebar"
						/>
						{waiting ? <View pointerEvents="none" style={styles.dot} /> : null}
					</Animated.View>
				)}
			</View>
			<View style={styles.middle}>{children}</View>
			<View style={[styles.side, styles.end]}>
				{actions ? (
					<View style={[styles.round, styles.actions]}>{actions}</View>
				) : null}
			</View>
		</View>
	);
}

/** Two buttons and their rim: both sides as wide, so the title is centred. */
const SIDE = 78;
const ROUND = 40;

const styles = StyleSheet.create({
	bar: {
		alignItems: "center",
		backgroundColor: color.background,
		flexDirection: "row",
		// The composer's own margin, so the buttons stand on its edges.
		paddingHorizontal: space.md,
	},
	side: { height: 56, justifyContent: "center", width: SIDE },
	end: { alignItems: "flex-end" },
	round: {
		alignItems: "center",
		backgroundColor: color.raised,
		borderColor: color.line,
		borderRadius: ROUND / 2,
		borderWidth: 1,
		height: ROUND,
		justifyContent: "center",
		width: ROUND,
	},
	actions: { flexDirection: "row", width: SIDE },
	middle: { alignItems: "center", flex: 1, paddingHorizontal: space.sm },
	// On the rim, at the corner.
	dot: {
		backgroundColor: color.attention,
		borderColor: color.background,
		borderRadius: 6,
		borderWidth: 2,
		height: 12,
		position: "absolute",
		right: 0,
		top: 0,
		width: 12,
	},
});
