import type { LucideIcon } from "lucide-react-native";
import {
	ActionSheetIOS,
	Alert,
	Modal,
	Platform,
	Pressable,
	StyleSheet,
} from "react-native";
import Animated, { FadeIn, SlideInDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { create } from "zustand";
import { pressedControl } from "@/lib/pressed";
import { color, radius, space } from "@/lib/theme";
import { Icon, Press, Txt } from "./ui";

export type MenuItem = {
	readonly title: string;
	readonly icon?: LucideIcon;
	readonly danger?: boolean;
	/** Shown, not to be pressed: the menu's title says why. */
	readonly disabled?: boolean;
	readonly onPress: () => void;
};

type OpenMenu = {
	readonly title?: string;
	readonly items: readonly MenuItem[];
};

const useMenu = create<{ open: OpenMenu | null }>(() => ({ open: null }));

/** A list of actions: the system's sheet on iOS, the app's own on Android, which has none. */
export function showMenu(menu: OpenMenu) {
	if (Platform.OS !== "ios") return useMenu.setState({ open: menu });
	const danger = menu.items.findIndex((item) => item.danger);
	ActionSheetIOS.showActionSheetWithOptions(
		{
			title: menu.title,
			anchor: pressedControl(),
			options: [...menu.items.map((item) => item.title), "Cancel"],
			cancelButtonIndex: menu.items.length,
			disabledButtonIndices: menu.items.flatMap((item, index) =>
				item.disabled ? [index] : [],
			),
			...(danger < 0 ? {} : { destructiveButtonIndex: danger }),
			userInterfaceStyle: "dark",
		},
		(index) => menu.items[index]?.onPress(),
	);
}

/** Asks before something that cannot be taken back. */
export function confirm(ask: {
	readonly title: string;
	readonly detail?: string;
	readonly action: string;
	readonly danger?: boolean;
	readonly onConfirm: () => void;
}) {
	Alert.alert(ask.title, ask.detail, [
		{ text: "Cancel", style: "cancel" },
		{
			text: ask.action,
			style: ask.danger ? "destructive" : "default",
			onPress: ask.onConfirm,
		},
	]);
}

/** Draws the open menu on Android; mounted once, at the root. */
export function MenuHost() {
	const open = useMenu((state) => state.open);
	const insets = useSafeAreaInsets();
	const close = () => useMenu.setState({ open: null });
	if (!open) return null;
	return (
		<Modal animationType="none" onRequestClose={close} transparent visible>
			<Animated.View entering={FadeIn.duration(120)} style={styles.shade}>
				<Pressable
					accessibilityLabel="Close menu"
					onPress={close}
					style={StyleSheet.absoluteFill}
				/>
				<Animated.View
					entering={SlideInDown.duration(220)}
					style={[styles.sheet, { paddingBottom: insets.bottom + space.sm }]}
				>
					{open.title ? (
						<Txt
							numberOfLines={2}
							size="small"
							style={styles.title}
							tone="muted"
						>
							{open.title}
						</Txt>
					) : null}
					{open.items.map((item) => (
						<Press
							accessibilityLabel={item.title}
							accessibilityState={{ disabled: item.disabled }}
							disabled={item.disabled}
							key={item.title}
							onPress={() => {
								close();
								item.onPress();
							}}
							style={[styles.item, item.disabled ? styles.disabled : null]}
						>
							{item.icon ? (
								<Icon
									of={item.icon}
									tint={item.danger ? color.failure : color.secondary}
								/>
							) : null}
							<Txt size="row" tone={item.danger ? "failure" : "text"}>
								{item.title}
							</Txt>
						</Press>
					))}
				</Animated.View>
			</Animated.View>
		</Modal>
	);
}

const styles = StyleSheet.create({
	shade: {
		backgroundColor: "rgba(0,0,0,0.55)",
		flex: 1,
		justifyContent: "flex-end",
	},
	sheet: {
		backgroundColor: color.raised,
		borderTopLeftRadius: radius.bubble,
		borderTopRightRadius: radius.bubble,
		paddingTop: space.md,
	},
	title: { paddingBottom: space.sm, paddingHorizontal: space.xl },
	disabled: { opacity: 0.4 },
	item: {
		alignItems: "center",
		flexDirection: "row",
		gap: space.lg,
		minHeight: 52,
		paddingHorizontal: space.xl,
	},
});
