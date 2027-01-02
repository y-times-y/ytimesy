import {
	HStack,
	Image,
	Rectangle,
	Spacer,
	Text,
	VStack,
} from "@expo/ui/swift-ui";
import {
	activityBackgroundTint,
	font,
	foregroundStyle,
	frame,
	lineLimit,
	monospacedDigit,
	multilineTextAlignment,
	opacity,
	padding,
	renderingMode,
	resizable,
} from "@expo/ui/swift-ui/modifiers";
import { Asset } from "expo-asset";
import { File } from "expo-file-system";
import {
	createLiveActivity,
	type LiveActivityLayout,
	widgetsDirectory,
} from "expo-widgets";
import { LIVE_BOX, type LiveBox } from "#/domain/phone-agents";
import type { BoxFactory } from "./agents-box";

/** Stands in the drawing for the mark's file, whose place only the phone knows. */
const MARK_FILE = "ytimesy-mark-file";

/**
 * What every agent is doing, on the Lock Screen and in the Dynamic Island. The
 * system draws it while the app is closed, from this function's own text: it
 * may use nothing from outside itself but the components and modifiers.
 */
function AgentsBox(box: LiveBox): LiveActivityLayout {
	"widget";
	const WHITE = "#F2F2F0";
	const QUIET = "#A0A0A4";
	const NEEDS = "#7FB4FF";
	const SQUARES = [
		[1, 0.75, 0.45],
		[0.75, 0.45, 0.3],
		[0.45, 0.3, 0.2],
	];
	const mark = (size: number, color: string) => (
		<Image
			uiImage="ytimesy-mark-file"
			modifiers={[
				resizable(),
				renderingMode("template"),
				foregroundStyle(color),
				frame({ width: size, height: size }),
			]}
		/>
	);
	const squares = (color: string) => (
		<VStack spacing={0.9}>
			{SQUARES.map((line, y) => (
				<HStack key={String(y)} spacing={0.9}>
					{line.map((strength, x) => (
						<Rectangle
							key={String(x)}
							modifiers={[
								foregroundStyle(color),
								opacity(strength),
								frame({ width: 3.8, height: 3.8 }),
							]}
						/>
					))}
				</HStack>
			))}
		</VStack>
	);
	type Row = LiveBox["rows"][number];
	const sign = (row: Row) => {
		if (row.state === "needs you") return mark(16, NEEDS);
		if (row.state === "working") return squares(row.color);
		return (
			<Image
				systemName={row.state === "done" ? "checkmark" : "minus"}
				size={11}
				color={row.state === "done" ? row.color : QUIET}
			/>
		);
	};
	const word = (row: Row) => {
		const needs = row.state === "needs you";
		if (row.since)
			return (
				<Text
					date={new Date(row.since)}
					dateStyle="timer"
					modifiers={[
						font({ size: 13 }),
						monospacedDigit(),
						foregroundStyle(QUIET),
						multilineTextAlignment("trailing"),
						lineLimit(1),
						frame({ width: 64, alignment: "trailing" }),
					]}
				/>
			);
		return (
			<Text
				modifiers={[
					font({ size: 13, weight: needs ? "semibold" : "regular" }),
					foregroundStyle(needs ? NEEDS : QUIET),
					lineLimit(1),
				]}
			>
				{needs
					? "Needs you"
					: row.pull
						? `#${row.pull}`
						: row.state === "done"
							? "Done"
							: row.state === "stopped"
								? "Stopped"
								: "Working"}
			</Text>
		);
	};
	const rows = (
		<VStack spacing={7} alignment="leading">
			{box.rows.map((row, index) => (
				<HStack key={String(index)} spacing={9}>
					<HStack modifiers={[frame({ width: 16, height: 16 })]}>
						{sign(row)}
					</HStack>
					<Text
						modifiers={[
							font({
								size: 14,
								weight: row.state === "needs you" ? "semibold" : "regular",
							}),
							foregroundStyle(WHITE),
							lineLimit(1),
						]}
					>
						{row.title}
					</Text>
					<Spacer />
					{word(row)}
				</HStack>
			))}
			{box.more ? (
				<Text
					modifiers={[
						font({ size: 13 }),
						foregroundStyle(QUIET),
						padding({ leading: 25 }),
					]}
				>
					{`${box.more} more`}
				</Text>
			) : null}
		</VStack>
	);
	// The open island is 160 points high at most and cuts off the rest: four
	// lines fit when what is above them stays beside the camera.
	const heading = (text: string, color: string) => (
		<Text
			modifiers={[
				font({ size: 14, weight: "semibold" }),
				foregroundStyle(color),
				lineLimit(1),
			]}
		>
			{text}
		</Text>
	);
	const count = (
		<Text
			modifiers={[
				font({ size: 14, weight: "semibold" }),
				foregroundStyle(box.needs ? NEEDS : WHITE),
			]}
		>
			{String(box.needs || box.working)}
		</Text>
	);
	return {
		banner: (
			<VStack
				spacing={9}
				alignment="leading"
				modifiers={[
					padding({ horizontal: 16, vertical: 14 }),
					activityBackgroundTint("#1C1D20"),
				]}
			>
				<HStack spacing={8}>
					{mark(18, WHITE)}
					{heading(box.title, WHITE)}
					<Spacer />
				</HStack>
				{rows}
			</VStack>
		),
		compactLeading: mark(18, WHITE),
		compactTrailing: count,
		minimal: box.needs ? mark(16, NEEDS) : count,
		expandedLeading: (
			<HStack spacing={7} modifiers={[padding({ leading: 6 })]}>
				{mark(18, WHITE)}
				{box.working || !box.needs
					? heading(box.working ? `${box.working} working` : box.title, WHITE)
					: null}
			</HStack>
		),
		expandedTrailing: box.needs ? (
			<HStack modifiers={[padding({ trailing: 6 })]}>
				{heading(`${box.needs} need${box.needs > 1 ? "" : "s"} you`, NEEDS)}
			</HStack>
		) : null,
		expandedBottom: (
			<HStack modifiers={[padding({ horizontal: 6, top: 4 })]}>{rows}</HStack>
		),
	};
}

/** The mark, put where the system can read it while the app is closed. */
function markFile() {
	if (!widgetsDirectory) return MARK_FILE;
	const shared = new File(widgetsDirectory, "y-mark.png");
	if (!shared.exists)
		void Asset.fromModule(require("../../assets/notification-icon.png"))
			.downloadAsync()
			.then(({ localUri }) => {
				if (localUri && !shared.exists) new File(localUri).copy(shared);
			})
			.catch(() => undefined);
	return shared.uri;
}

/** Null in an app without the box: Expo Go, or one from before it. */
function factory(): BoxFactory | null {
	try {
		// Compiled, the drawing is its own text (the "widget" directive).
		const drawing = AgentsBox as unknown as string;
		return createLiveActivity(
			LIVE_BOX,
			drawing.replaceAll(MARK_FILE, markFile()) as unknown as typeof AgentsBox,
		);
	} catch {
		return null;
	}
}

export const agentsBoxes: BoxFactory | null = factory();
