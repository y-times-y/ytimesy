import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
	useAnimatedStyle,
	useSharedValue,
	withSpring,
} from "react-native-reanimated";
import { runOnJS } from "react-native-worklets";
import { haptic } from "@/lib/haptics";
import { color, space } from "@/lib/theme";
import { Press, Txt } from "./ui";

type Level = { readonly id: string; readonly label: string };
const THUMB = 26;
const TRACK = 6;
const SPRING = { damping: 26, stiffness: 340, mass: 0.6 };

/** How hard the model thinks: drag along the levels, or tap one. */
export function LevelSlider({
	levels,
	value,
	onPick,
}: {
	levels: readonly Level[];
	value: string | undefined;
	onPick: (id: string) => void;
}) {
	const at = Math.max(
		0,
		levels.findIndex(({ id }) => id === value),
	);
	const [width, setWidth] = useState(0);
	const step = width / levels.length;
	/** The thumb's centre. */
	const x = useSharedValue(0);
	const placed = useSharedValue(false);
	useEffect(() => {
		if (!step) return;
		const goal = step * (at + 0.5);
		x.value = placed.value ? withSpring(goal, SPRING) : goal;
		placed.value = true;
	}, [at, step, x, placed]);

	const pick = (index: number) => {
		const level = levels[index];
		if (!level || level.id === value) return;
		haptic("select");
		onPick(level.id);
	};
	const count = levels.length;
	const last = useSharedValue(at);
	const drag = Gesture.Pan()
		// Sideways only: up and down still moves the sheet.
		.activeOffsetX([-6, 6])
		.failOffsetY([-10, 10])
		.onStart(() => {
			last.value = at;
		})
		.onUpdate((event) => {
			x.value = Math.min(Math.max(event.x, step / 2), width - step / 2);
			const index = Math.min(
				count - 1,
				Math.max(0, Math.floor(event.x / step)),
			);
			if (index === last.value) return;
			last.value = index;
			runOnJS(pick)(index);
		})
		.onFinalize(() => {
			x.value = withSpring(step * (last.value + 0.5), SPRING);
		});
	const thumb = useAnimatedStyle(() => ({
		transform: [{ translateX: x.value - THUMB / 2 }],
	}));
	const filled = useAnimatedStyle(() => ({ width: x.value }));

	return (
		<View style={styles.slider}>
			<View style={styles.heading}>
				<Txt size="label" tone="secondary">
					Reasoning
				</Txt>
				<Txt size="label" tone="strong" weight="600">
					{levels[at]?.label}
				</Txt>
			</View>
			<GestureDetector gesture={drag}>
				<View
					collapsable={false}
					onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
					style={styles.lane}
				>
					<View style={styles.track}>
						<Animated.View style={[styles.filled, filled]} />
					</View>
					<View style={styles.stops}>
						{levels.map(({ id, label }, index) => (
							<Press
								accessibilityLabel={`Reasoning: ${label}`}
								accessibilityState={{ selected: index === at }}
								key={id}
								onPress={() => pick(index)}
								sink={1}
								style={styles.stop}
								testID={`level-${id}`}
							>
								<View style={[styles.dot, index <= at ? styles.dotOn : null]} />
							</Press>
						))}
					</View>
					{width ? (
						<Animated.View pointerEvents="none" style={[styles.thumb, thumb]} />
					) : null}
				</View>
			</GestureDetector>
		</View>
	);
}

const styles = StyleSheet.create({
	slider: { gap: space.xs },
	heading: { flexDirection: "row", justifyContent: "space-between" },
	lane: { height: 44, justifyContent: "center" },
	track: {
		backgroundColor: color.bubble,
		borderRadius: TRACK / 2,
		height: TRACK,
		overflow: "hidden",
	},
	filled: { backgroundColor: color.faint, height: TRACK },
	stops: { ...StyleSheet.absoluteFill, flexDirection: "row" },
	stop: { alignItems: "center", flex: 1, justifyContent: "center" },
	dot: {
		backgroundColor: color.faint,
		borderRadius: 2,
		height: 4,
		width: 4,
	},
	dotOn: { backgroundColor: color.secondary },
	thumb: {
		backgroundColor: color.strong,
		borderRadius: THUMB / 2,
		boxShadow: "0 1px 4px rgba(0,0,0,0.45)",
		height: THUMB,
		left: 0,
		position: "absolute",
		width: THUMB,
	},
});
