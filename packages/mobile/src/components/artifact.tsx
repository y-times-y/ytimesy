import * as Clipboard from "expo-clipboard";
import {
	Check,
	Circle,
	CircleCheck,
	CircleDot,
	Copy,
} from "lucide-react-native";
import { memo, type ReactNode, useMemo, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import Svg, { Line, Path, Rect } from "react-native-svg";
import WebView from "react-native-webview";
import {
	ARTIFACT_LIMITS,
	ARTIFACT_SERIES_COLORS,
	type Artifact,
	type ArtifactChart,
	type ArtifactPanel,
	type ArtifactStat,
	artifactKind,
	artifactText,
	cellText,
	clampFrameHeight,
	statValue,
} from "#/domain/artifact";
import {
	labelEvery,
	parseDelta,
	type StatusTone,
	statusColumns,
	statusTone,
	valueFormat,
} from "#/domain/artifact-visual";
import { canvasDocument } from "#/domain/canvas";
import { haptic } from "@/lib/haptics";
import { color, radius, space } from "@/lib/theme";
import { Icon, Press, Txt } from "./ui";

const TONE: Record<StatusTone, keyof typeof color> = {
	success: "success",
	danger: "failure",
	attention: "link",
	info: "link",
	neutral: "secondary",
};

/** A card in a reply (src/domain/artifact.ts), drawn from the same data as the web's. */
export const ArtifactCard = memo(function ArtifactCard({
	artifact,
}: {
	artifact: Artifact;
}) {
	const [copied, setCopied] = useState(false);
	const copy = async () => {
		await Clipboard.setStringAsync(artifactText(artifact));
		haptic("select");
		setCopied(true);
		setTimeout(() => setCopied(false), 1_500);
	};
	return (
		<View style={styles.card} testID="artifact">
			<View style={styles.head}>
				<Txt size="label" style={styles.grow} tone="strong" weight="600">
					{artifact.title || artifactKind(artifact)}
				</Txt>
				{artifact.type === "html" ? null : (
					<Press accessibilityLabel="Copy as text" hitSlop={12} onPress={copy}>
						<Icon
							of={copied ? Check : Copy}
							size={15}
							tint={copied ? color.success : color.muted}
						/>
					</Press>
				)}
			</View>
			{artifact.type === "html" ? (
				<Page height={artifact.height} html={artifact.html} />
			) : artifact.type === "dashboard" ? (
				<Dashboard artifact={artifact} />
			) : (
				<Panel panel={artifact} title={artifact.title} />
			)}
		</View>
	);
});

/** A card whose JSON is still arriving. */
export function ArtifactWaiting() {
	return (
		<View
			accessibilityLabel="Drawing a card"
			style={[styles.card, styles.waiting]}
		/>
	);
}

function Panel({
	panel,
	title = "",
}: {
	panel: ArtifactPanel;
	title?: string;
}) {
	switch (panel.type) {
		case "stat":
			return <Stats stats={panel.stats} />;
		case "table":
			return <Table columns={panel.columns} rows={panel.rows} />;
		case "bar":
		case "line":
			return <Chart chart={panel} title={title} />;
		case "timeline":
			return (
				<View style={styles.list}>
					{panel.events.map((event, index) => (
						<Entry
							detail={event.detail}
							// biome-ignore lint/suspicious/noArrayIndexKey: an entry's place is its identity
							key={index}
							mark={event.status ?? "todo"}
							note={event.at}
							text={event.label}
						/>
					))}
				</View>
			);
		case "checklist":
			return (
				<View style={styles.list}>
					{panel.items.map((item, index) => (
						<Entry
							// biome-ignore lint/suspicious/noArrayIndexKey: an entry's place is its identity
							key={index}
							mark={item.done ? "done" : "todo"}
							text={item.text}
						/>
					))}
				</View>
			);
	}
}

function Entry({
	mark,
	text,
	note,
	detail,
}: {
	mark: "done" | "active" | "todo";
	text: string;
	note?: string;
	detail?: string;
}) {
	return (
		<View style={styles.entry}>
			<View style={styles.entryMark}>
				<Icon
					of={
						mark === "done"
							? CircleCheck
							: mark === "active"
								? CircleDot
								: Circle
					}
					size={16}
					tint={
						mark === "done"
							? color.success
							: mark === "active"
								? color.link
								: color.faint
					}
				/>
			</View>
			<View style={styles.grow}>
				<Txt selectable size="label">
					{text}
				</Txt>
				{note ? (
					<Txt size="tiny" tone="muted">
						{note}
					</Txt>
				) : null}
				{detail ? (
					<Txt selectable size="small" tone="secondary">
						{detail}
					</Txt>
				) : null}
			</View>
		</View>
	);
}

function Stats({ stats }: { stats: readonly ArtifactStat[] }) {
	return (
		<View style={styles.stats}>
			{stats.map((stat, index) => {
				const delta = stat.delta ? parseDelta(stat.delta) : null;
				return (
					// biome-ignore lint/suspicious/noArrayIndexKey: a number's place is its identity
					<View key={index} style={styles.stat}>
						<Txt size="tiny" tone="muted">
							{stat.label}
						</Txt>
						<Txt selectable size="title" tone="strong">
							{statValue(stat)}
						</Txt>
						{delta ? (
							<Txt
								size="tiny"
								tone={
									delta.tone === "up"
										? "success"
										: delta.tone === "down"
											? "failure"
											: "muted"
								}
							>
								{delta.tone === "up" ? "+" : delta.tone === "down" ? "-" : ""}
								{delta.text}
							</Txt>
						) : null}
						{stat.note ? (
							<Txt size="tiny" tone="muted">
								{stat.note}
							</Txt>
						) : null}
					</View>
				);
			})}
		</View>
	);
}

/** Two columns share the card's width; more scroll sideways. */
function Table({
	columns,
	rows,
}: {
	columns: readonly string[];
	rows: readonly (readonly (string | number | null)[])[];
}) {
	const statuses = useMemo(() => statusColumns(columns, rows), [columns, rows]);
	const fits = columns.length <= 2;
	const cell = (body: ReactNode, column: number) => (
		<View
			key={column}
			style={fits ? (column ? styles.cellWide : styles.cellFirst) : styles.cell}
		>
			{body}
		</View>
	);
	const body = (
		<View style={fits ? null : styles.scrolled}>
			<View style={styles.tableRow}>
				{columns.map((name, column) =>
					cell(
						<Txt size="tiny" tone="muted" weight="600">
							{name}
						</Txt>,
						column,
					),
				)}
			</View>
			{rows.map((row, index) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: a row's place is its identity
				<View key={index} style={[styles.tableRow, styles.tableLine]}>
					{columns.map((_, column) => {
						const value = row[column] ?? null;
						const tone = statuses[column] ? statusTone(value) : null;
						return cell(
							<Txt selectable size="label" tone={tone ? TONE[tone] : "text"}>
								{cellText(value)}
							</Txt>,
							column,
						);
					})}
				</View>
			))}
		</View>
	);
	return fits ? (
		body
	) : (
		<ScrollView horizontal showsHorizontalScrollIndicator={false}>
			{body}
		</ScrollView>
	);
}

const PLOT = 150;
const seriesColor = (index: number) =>
	ARTIFACT_SERIES_COLORS[index % ARTIFACT_SERIES_COLORS.length] ?? color.link;

function Chart({ chart, title }: { chart: ArtifactChart; title: string }) {
	const [width, setWidth] = useState(0);
	const values = chart.series.flatMap((one) => one.y);
	const format = valueFormat(title, ...chart.series.map((one) => one.name));
	const highest = Math.max(...values);
	const lowest = Math.min(...values);
	const top = chart.type === "bar" ? Math.max(0, highest) : highest;
	const bottom = chart.type === "bar" ? Math.min(0, lowest) : lowest;
	const at = (value: number) =>
		6 + (PLOT - 12) * (1 - (value - bottom) / (top - bottom || 1));
	const count = chart.x.length;
	const step = width / count;
	const every = labelEvery(chart.x, step, 7);
	const bar = Math.min(28, Math.max(1, (step * 0.72) / chart.series.length));
	return (
		<View>
			{chart.series.length > 1 ? (
				<View style={styles.legend}>
					{chart.series.map((one, index) => (
						<View key={one.name} style={styles.legendItem}>
							<View
								style={[styles.swatch, { backgroundColor: seriesColor(index) }]}
							/>
							<Txt size="tiny" tone="secondary">
								{one.name}
							</Txt>
						</View>
					))}
				</View>
			) : null}
			<View style={styles.scale}>
				<Txt size="tiny" tone="muted">
					{format.short(top)}
				</Txt>
			</View>
			<View
				accessibilityLabel={artifactText(chart)}
				accessibilityRole="image"
				onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
				style={{ height: PLOT }}
			>
				{width ? (
					<Svg height={PLOT} width={width}>
						{[top, bottom].map((value) => (
							<Line
								key={value === top ? "top" : "bottom"}
								stroke={color.line}
								x1={0}
								x2={width}
								y1={at(value)}
								y2={at(value)}
							/>
						))}
						{chart.series.map((one, series) =>
							chart.type === "bar" ? (
								one.y.map((value, index) => (
									<Rect
										fill={seriesColor(series)}
										height={Math.max(1, Math.abs(at(value) - at(0)))}
										// biome-ignore lint/suspicious/noArrayIndexKey: a bar's place is its identity
										key={`${series}-${index}`}
										rx={Math.min(3, bar / 3)}
										width={Math.max(1, bar - 2)}
										x={
											step * (index + 0.5) +
											bar * (series - chart.series.length / 2) +
											1
										}
										y={Math.min(at(value), at(0))}
									/>
								))
							) : (
								<Path
									d={one.y
										.map(
											(value, index) =>
												`${index ? "L" : "M"}${step * (index + 0.5)} ${at(value)}`,
										)
										.join("")}
									fill="none"
									key={one.name}
									stroke={seriesColor(series)}
									strokeLinecap="round"
									strokeLinejoin="round"
									strokeWidth={2}
								/>
							),
						)}
					</Svg>
				) : null}
			</View>
			<View style={styles.scale}>
				<Txt size="tiny" tone="muted">
					{format.short(bottom)}
				</Txt>
			</View>
			<View style={styles.names}>
				{width
					? chart.x.map((name, index) =>
							index % every ? null : (
								<Txt
									// biome-ignore lint/suspicious/noArrayIndexKey: a label's place is its identity
									key={index}
									numberOfLines={1}
									size="tiny"
									style={[
										styles.name,
										{
											left: step * index,
											width: step * every,
											textAlign: every > 1 ? "left" : "center",
										},
									]}
									tone="muted"
								>
									{name}
								</Txt>
							),
						)
					: null}
			</View>
		</View>
	);
}

function Dashboard({
	artifact,
}: {
	artifact: Extract<Artifact, { type: "dashboard" }>;
}) {
	const [chosen, setChosen] = useState(0);
	const tab = artifact.tabs[chosen] ?? artifact.tabs[0];
	return (
		<View style={styles.dashboard}>
			{artifact.stats?.length ? <Stats stats={artifact.stats} /> : null}
			{artifact.tabs.length > 1 ? (
				<ScrollView
					contentContainerStyle={styles.tabs}
					horizontal
					showsHorizontalScrollIndicator={false}
				>
					{artifact.tabs.map((one, index) => (
						<Press
							accessibilityRole="tab"
							accessibilityState={{ selected: index === chosen }}
							// biome-ignore lint/suspicious/noArrayIndexKey: a tab's place is its identity
							key={index}
							onPress={() => setChosen(index)}
							style={[styles.tab, index === chosen ? styles.tabChosen : null]}
						>
							<Txt size="small" tone={index === chosen ? "strong" : "muted"}>
								{one.name}
							</Txt>
						</Press>
					))}
				</ScrollView>
			) : null}
			{tab ? <Panel panel={tab} title={tab.name} /> : null}
		</View>
	);
}

/** Tells the card how tall its page is, now and when it changes (the web's rule, canvas-kit.ts). */
const MEASURE = `(function(){var d=document.documentElement;function say(){var r=d.getBoundingClientRect().height;window.ReactNativeWebView.postMessage(String(Math.ceil(Math.max(r,d.scrollHeight>d.clientHeight+1?d.scrollHeight:0))))}
new ResizeObserver(say).observe(d);say()})();true;`;

/** The page lies on the card itself, with no box of its own. */
const PAGE_THEME = {
	mode: "dark",
	vars: { bg: color.surface, surface: color.raised },
} as const;

/**
 * A designed card: the same document the web shows in its sandboxed frame,
 * with its offline policy (CANVAS_CSP). It has no address of its own, keeps
 * nothing and cannot open another page.
 */
function Page({ html, height }: { html: string; height?: number }) {
	const [tall, setTall] = useState(
		height ?? ARTIFACT_LIMITS.htmlHeight.fallback,
	);
	const source = useMemo(
		() => ({
			// Without a doctype the body stretches to the whole view.
			html: `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">${canvasDocument(html, PAGE_THEME, { inline: true })}`,
		}),
		[html],
	);
	return (
		<WebView<object>
			incognito
			injectedJavaScript={MEASURE}
			nestedScrollEnabled
			onMessage={({ nativeEvent }) => {
				const measured = Number(nativeEvent.data);
				if (measured > 0) setTall(clampFrameHeight(measured));
			}}
			onShouldStartLoadWithRequest={({ url }) => url.startsWith("about:")}
			originWhitelist={["about:*"]}
			scrollEnabled={tall >= ARTIFACT_LIMITS.htmlHeight.max}
			source={source}
			style={[styles.page, { height: tall }]}
		/>
	);
}

const styles = StyleSheet.create({
	card: {
		backgroundColor: color.surface,
		borderColor: color.line,
		borderCurve: "continuous",
		borderRadius: radius.md,
		borderWidth: 1,
		gap: space.md,
		overflow: "hidden",
		padding: space.md,
	},
	waiting: { height: 96 },
	head: { alignItems: "center", flexDirection: "row", gap: space.md },
	grow: { flex: 1 },
	list: { gap: space.md },
	entry: { flexDirection: "row", gap: space.sm },
	entryMark: { paddingTop: 2 },
	stats: { flexDirection: "row", flexWrap: "wrap", gap: space.md },
	stat: { flexBasis: "45%", flexGrow: 1, gap: 2 },
	scrolled: { minWidth: "100%" },
	tableRow: { flexDirection: "row", paddingVertical: space.sm },
	tableLine: { borderTopColor: color.line, borderTopWidth: 1 },
	cell: { paddingRight: space.lg, width: 140 },
	cellFirst: { flex: 2, paddingRight: space.md },
	cellWide: { flex: 3 },
	legend: {
		flexDirection: "row",
		flexWrap: "wrap",
		gap: space.md,
		paddingBottom: space.sm,
	},
	legendItem: { alignItems: "center", flexDirection: "row", gap: 6 },
	swatch: { borderRadius: 2, height: 8, width: 8 },
	scale: { alignItems: "flex-end" },
	names: { height: 18 },
	name: { position: "absolute" },
	dashboard: { gap: space.md },
	tabs: { gap: space.xs },
	tab: {
		borderRadius: radius.sm,
		paddingHorizontal: space.md,
		paddingVertical: 6,
	},
	tabChosen: { backgroundColor: color.selected },
	// The page has its own margin (16), as the card does.
	page: {
		backgroundColor: "transparent",
		flex: 0,
		margin: -space.lg,
		marginTop: -space.md,
	},
});
