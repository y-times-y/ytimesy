import type { LucideIcon } from "lucide-react-native";
import type { ReactNode } from "react";
import {
	ActivityIndicator,
	Pressable,
	type PressableProps,
	type StyleProp,
	StyleSheet,
	Switch,
	Text,
	type TextProps,
	View,
	type ViewStyle,
} from "react-native";
import Animated, {
	useAnimatedStyle,
	useSharedValue,
	withTiming,
} from "react-native-reanimated";
import { rememberPressed } from "@/lib/pressed";
import { color, radius, space, type } from "@/lib/theme";

type Size = keyof typeof type;

/** Text in the app's type scale. Very large system sizes stop growing at 1.6x. */
export function Txt({
	size = "body",
	tone = "text",
	weight,
	style,
	...props
}: TextProps & {
	size?: Size;
	tone?: keyof typeof color;
	weight?: "400" | "500" | "600";
}) {
	return (
		<Text
			maxFontSizeMultiplier={1.6}
			{...props}
			style={[
				type[size],
				{ color: color[tone] },
				weight ? { fontWeight: weight } : null,
				style,
			]}
		/>
	);
}

/** One icon family: lucide, 1.5 stroke, neutral unless colour means something. */
export function Icon({
	of: Shape,
	size = 18,
	tint = color.secondary,
}: {
	of: LucideIcon;
	size?: number;
	tint?: string;
}) {
	return <Shape size={size} color={tint} strokeWidth={1.75} />;
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
const PRESS_MS = 110;
const DISABLED_OPACITY = 0.35;

/** Anything tappable: it gives under the finger at once. */
export function Press({
	style,
	sink = 0.97,
	disabled,
	quietlyDisabled,
	...props
}: Omit<PressableProps, "style"> & {
	/** Nothing to tap, but not faded: it is still there to read. */
	quietlyDisabled?: boolean;
	style?: StyleProp<ViewStyle>;
	/** How far it shrinks while held. */
	sink?: number;
}) {
	const held = useSharedValue(0);
	const rest = disabled && !quietlyDisabled ? DISABLED_OPACITY : 1;
	const animated = useAnimatedStyle(() => ({
		opacity: rest * (1 - held.value * 0.25),
		transform: [{ scale: 1 - held.value * (1 - sink) }],
	}));
	return (
		<AnimatedPressable
			accessibilityRole="button"
			disabled={disabled}
			{...props}
			onPressIn={(event) => {
				held.value = withTiming(1, { duration: PRESS_MS });
				rememberPressed(event);
				props.onPressIn?.(event);
			}}
			onPressOut={(event) => {
				held.value = withTiming(0, { duration: PRESS_MS * 2 });
				props.onPressOut?.(event);
			}}
			style={[style, animated]}
		/>
	);
}

/** A round icon control with a full-size touch target. */
export function IconButton({
	icon,
	label,
	onPress,
	size = 20,
	tint,
	testID,
	disabled,
}: {
	icon: LucideIcon;
	label: string;
	onPress: () => void;
	size?: number;
	tint?: string;
	testID?: string;
	disabled?: boolean;
}) {
	return (
		<Press
			accessibilityLabel={label}
			disabled={disabled}
			hitSlop={6}
			onPress={onPress}
			sink={0.88}
			style={styles.iconButton}
			testID={testID}
		>
			<Icon of={icon} size={size} tint={tint ?? color.text} />
		</Press>
	);
}

export function Button({
	title,
	onPress,
	kind = "primary",
	busy,
	disabled,
	icon,
	style,
	testID,
}: {
	title: string;
	onPress: () => void;
	kind?: "primary" | "quiet" | "danger";
	busy?: boolean;
	disabled?: boolean;
	icon?: ReactNode;
	style?: StyleProp<ViewStyle>;
	testID?: string;
}) {
	const tone = {
		primary: "onPrimary",
		quiet: "text",
		danger: "failure",
	} as const;
	return (
		<Press
			accessibilityLabel={title}
			accessibilityState={{ busy, disabled }}
			disabled={disabled || busy}
			onPress={onPress}
			style={[
				styles.button,
				kind === "primary" ? styles.primary : styles.quiet,
				style,
			]}
			testID={testID}
		>
			{busy ? (
				<ActivityIndicator
					color={kind === "primary" ? color.onPrimary : color.text}
					size="small"
				/>
			) : (
				icon
			)}
			<Txt numberOfLines={1} size="label" tone={tone[kind]} weight="600">
				{title}
			</Txt>
		</Press>
	);
}

/** The system's switch in the app's colours, level with its row's text. */
export function Toggle({
	label,
	on,
	onChange,
	testID,
}: {
	label: string;
	on: boolean;
	onChange: (on: boolean) => void;
	testID?: string;
}) {
	return (
		<Switch
			accessibilityLabel={label}
			onValueChange={onChange}
			// iOS puts a switch at the top of its row otherwise.
			style={styles.toggle}
			testID={testID}
			thumbColor={color.strong}
			trackColor={{ false: color.bubble, true: color.attention }}
			value={on}
		/>
	);
}

export function Card({
	children,
	style,
	testID,
}: {
	children: ReactNode;
	style?: StyleProp<ViewStyle>;
	testID?: string;
}) {
	return (
		<View style={[styles.card, style]} testID={testID}>
			{children}
		</View>
	);
}

/** A screen with nothing to list: what is true, and the one thing to do. */
export function Empty({
	title,
	detail,
	action,
	icon,
}: {
	title: string;
	detail?: string;
	action?: { title: string; onPress: () => void };
	icon?: ReactNode;
}) {
	return (
		<View style={styles.empty}>
			{icon}
			<Txt size="title" style={styles.center}>
				{title}
			</Txt>
			{detail ? (
				<Txt size="label" style={styles.center} tone="muted">
					{detail}
				</Txt>
			) : null}
			{action ? (
				<Button
					kind="quiet"
					onPress={action.onPress}
					style={styles.emptyAction}
					title={action.title}
				/>
			) : null}
		</View>
	);
}

export function ErrorNote({ message }: { message: string }) {
	return (
		<View accessibilityRole="alert" style={styles.error} testID="error-note">
			<Txt selectable size="label" tone="errorText">
				{message}
			</Txt>
		</View>
	);
}

export function Loading({ note }: { note?: string }) {
	return (
		<View style={styles.empty}>
			<ActivityIndicator color={color.muted} />
			{note ? (
				<Txt size="label" tone="muted">
					{note}
				</Txt>
			) : null}
		</View>
	);
}

export const styles = StyleSheet.create({
	iconButton: {
		alignItems: "center",
		height: 36,
		justifyContent: "center",
		width: 36,
	},
	button: {
		alignItems: "center",
		borderCurve: "continuous",
		borderRadius: radius.md,
		flexDirection: "row",
		gap: space.sm,
		justifyContent: "center",
		minHeight: 46,
		paddingHorizontal: space.lg,
	},
	toggle: { alignSelf: "center" },
	primary: { backgroundColor: color.primary },
	quiet: { backgroundColor: color.selected },
	card: {
		backgroundColor: color.surface,
		borderColor: color.line,
		borderCurve: "continuous",
		borderRadius: radius.lg,
		borderWidth: 1,
		gap: space.md,
		padding: space.lg,
	},
	empty: {
		alignItems: "center",
		flex: 1,
		gap: space.sm,
		justifyContent: "center",
		padding: space.xl,
	},
	emptyAction: { marginTop: space.md },
	center: { textAlign: "center" },
	error: {
		backgroundColor: color.errorSurface,
		borderColor: color.errorLine,
		borderCurve: "continuous",
		borderRadius: radius.md,
		borderWidth: 1,
		padding: space.md,
	},
});
