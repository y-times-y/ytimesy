import { memo, useEffect } from "react";
import { StyleSheet, View } from "react-native";
import Animated, {
	cancelAnimation,
	Easing,
	type SharedValue,
	useAnimatedStyle,
	useReducedMotion,
	useSharedValue,
	withRepeat,
	withTiming,
} from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";
import { Txt } from "./ui";

/** The Y-mark's five facets (public/brand/mark.svg), with a tint's shade for each. */
const FACETS = [
	["#F2F2F0", 0.95, "M4 8h6v4l6 6 6-6V2h6v13l-9 9v6h-6v-6l-9-9V8Z"],
	["#A7A7A5", 0.62, "m4 15 12 7v8h-3v-6l-9-9Z"],
	["#D0D0CE", 0.8, "m16 22 12-7-9 9v6h-3v-8Z"],
	["#BCBCBA", 0.72, "m4 8 6 4 6 6v4L4 15V8Z"],
	["#FFFFFF", 1, "m22 12 6-10v13l-12 7v-4l6-6Z"],
] as const;

/** The mark in the brand's greys, or in a thread's own colour. */
export const YMark = memo(function YMark({
	size = 28,
	tint,
}: {
	size?: number;
	tint?: string;
}) {
	return (
		<Svg height={size} viewBox="0 0 32 32" width={size}>
			{FACETS.map(([fill, shade, path]) => (
				<Path
					d={path}
					fill={tint ?? fill}
					fillOpacity={tint ? shade : 1}
					key={path}
				/>
			))}
		</Svg>
	);
});

/** "Y times Y". */
export function Wordmark({ size = 28 }: { size?: number }) {
	return (
		<View accessibilityLabel="ytimesy" accessible style={styles.wordmark}>
			<YMark size={size} />
			<Txt
				allowFontScaling={false}
				style={{
					color: "#F2F2F0",
					fontSize: size * 0.86,
					letterSpacing: -size * 0.03,
					lineHeight: size * 1.15,
				}}
				weight="500"
			>
				times
			</Txt>
			<YMark size={size} />
		</View>
	);
}

const CELLS = Array.from({ length: 9 }, (_, index) => ({
	id: `cell-${index}`,
	delay: ((index % 3) + Math.floor(index / 3)) / 6,
}));
const WAVE_MS = 1_200;

/** The web's working mark: a wave across a 3 by 3 grid. */
export const Spinner = memo(function Spinner({
	size = 14,
	tint = "#D4D4D4",
}: {
	size?: number;
	tint?: string;
}) {
	const time = useSharedValue(0);
	const still = useReducedMotion();
	useEffect(() => {
		if (still) return;
		time.value = withRepeat(
			withTiming(1, { duration: WAVE_MS, easing: Easing.linear }),
			-1,
		);
		return () => cancelAnimation(time);
	}, [still, time]);
	return (
		<View
			accessibilityLabel="Working"
			accessible
			style={[styles.grid, { gap: size * 0.1, height: size, width: size }]}
		>
			{CELLS.map(({ id, delay }) => (
				<Cell
					delay={delay}
					key={id}
					side={size * 0.26}
					time={time}
					tint={tint}
				/>
			))}
		</View>
	);
});

function Cell(props: {
	time: SharedValue<number>;
	delay: number;
	side: number;
	tint: string;
}) {
	const { time, delay, side, tint } = props;
	const wave = useAnimatedStyle(() => ({
		opacity: 0.15 + 0.425 * (Math.sin((time.value - delay) * 2 * Math.PI) + 1),
	}));
	return (
		<Animated.View
			style={[{ backgroundColor: tint, height: side, width: side }, wave]}
		/>
	);
}

const styles = StyleSheet.create({
	wordmark: { alignItems: "center", flexDirection: "row" },
	grid: { flexDirection: "row", flexWrap: "wrap" },
});
