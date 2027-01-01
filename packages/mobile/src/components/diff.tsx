import { ChevronDown, ChevronRight } from "lucide-react-native";
import { memo, useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import type { FileChangeEntry } from "#/domain/session-item";
import { lineKey, sideOf } from "@/lib/pulls";
import { color, radius, space } from "@/lib/theme";
import { type DiffLine, diffLines } from "@/lib/timeline";
import { Code } from "./code";
import { Icon, Press, Txt } from "./ui";

/** Lines drawn at first; a longer diff opens in full on request. */
const FIRST_LINES = 300;

export function Counts({
	additions,
	deletions,
}: {
	additions: number;
	deletions: number;
}) {
	return (
		<View
			accessibilityLabel={`${additions} added, ${deletions} removed`}
			accessible
			style={styles.counts}
		>
			<Txt size="tiny" style={styles.number} tone="success">
				+{additions}
			</Txt>
			<Txt size="tiny" style={styles.number} tone="failure">
				−{deletions}
			</Txt>
		</View>
	);
}

/** One file's change: its name and counts, and its diff when open. */
export const FileDiff = memo(function FileDiff({
	change,
	startsOpen = true,
	onLine,
	marked,
}: {
	change: FileChangeEntry;
	startsOpen?: boolean;
	/** A line was pressed. */
	onLine?: (path: string, line: DiffLine) => void;
	/** Lines with something written on them (see lineKey). */
	marked?: ReadonlySet<string>;
}) {
	const [open, setOpen] = useState(startsOpen);
	const parts = change.path.split("/");
	const name = parts.pop();
	return (
		<View style={styles.file}>
			<Press
				accessibilityLabel={`${change.path}, ${open ? "hide" : "show"} diff`}
				onPress={() => setOpen(!open)}
				sink={1}
				style={styles.head}
			>
				<Icon
					of={open ? ChevronDown : ChevronRight}
					size={16}
					tint={color.muted}
				/>
				<View style={styles.path}>
					<Txt
						numberOfLines={1}
						size="label"
						style={change.change === "delete" ? styles.gone : null}
						weight="500"
					>
						{name}
					</Txt>
					{parts.length ? (
						<Txt
							ellipsizeMode="head"
							numberOfLines={1}
							size="tiny"
							tone="muted"
						>
							{parts.join("/")}
						</Txt>
					) : null}
				</View>
				<Counts additions={change.additions} deletions={change.deletions} />
			</Press>
			{open ? (
				<Patch
					language={change.path.split(".").pop() ?? ""}
					marked={marked}
					onLine={onLine && ((line) => onLine(change.path, line))}
					patch={change.preview}
				/>
			) : null}
		</View>
	);
});

function Patch({
	patch,
	language,
	onLine,
	marked,
}: {
	patch: string | null;
	onLine?: (line: DiffLine) => void;
	marked?: ReadonlySet<string>;
	/** The file's ending, for the colours. */
	language: string;
}) {
	const [all, setAll] = useState(false);
	const lines = useMemo(() => (patch ? diffLines(patch) : []), [patch]);
	if (!lines.length)
		return (
			<Txt size="small" style={styles.none} tone="muted">
				No preview for this file.
			</Txt>
		);
	const shown = all ? lines : lines.slice(0, FIRST_LINES);
	return (
		<View style={styles.patch}>
			<ScrollView
				contentContainerStyle={styles.lines}
				horizontal
				showsHorizontalScrollIndicator={false}
			>
				<View style={styles.column}>
					{shown.map((line, index) => {
						const on =
							line.number !== null &&
							marked?.has(lineKey(sideOf(line.kind), line.number));
						const body = (
							<>
								<Txt
									selectable={false}
									size="code"
									style={[styles.gutter, on ? styles.marked : null]}
									tone={on ? "strong" : lineTone[line.kind]}
								>
									{line.number ?? ""}
								</Txt>
								<Txt selectable={!onLine} size="code" tone="faint">
									{line.kind === "hunk" ? (
										line.text
									) : (
										<Code language={language} text={line.text || " "} />
									)}
								</Txt>
							</>
						);
						const style = [styles.line, lineStyle[line.kind]];
						return onLine && line.number !== null ? (
							<Pressable
								accessibilityHint="Comment on this line"
								// biome-ignore lint/suspicious/noArrayIndexKey: a diff's lines do not move
								key={index}
								onPress={() => onLine(line)}
								style={({ pressed }) => [style, pressed ? styles.held : null]}
							>
								{body}
							</Pressable>
						) : (
							// biome-ignore lint/suspicious/noArrayIndexKey: a diff's lines do not move
							<View key={index} style={style}>
								{body}
							</View>
						);
					})}
				</View>
			</ScrollView>
			{shown.length < lines.length ? (
				<Press onPress={() => setAll(true)} style={styles.more}>
					<Txt size="small" tone="secondary">
						Show {lines.length - shown.length} more lines
					</Txt>
				</Press>
			) : null}
		</View>
	);
}

const lineTone = {
	added: "added",
	removed: "removed",
	context: "faint",
	hunk: "faint",
} as const;

const styles = StyleSheet.create({
	counts: { flexDirection: "row", gap: 6 },
	number: { fontVariant: ["tabular-nums"] },
	file: {
		backgroundColor: color.surface,
		borderColor: color.line,
		borderCurve: "continuous",
		borderRadius: radius.md,
		borderWidth: 1,
		overflow: "hidden",
	},
	head: {
		alignItems: "center",
		flexDirection: "row",
		gap: space.sm,
		minHeight: 48,
		paddingHorizontal: space.md,
		paddingVertical: space.sm,
	},
	path: { flex: 1 },
	gone: { textDecorationLine: "line-through" },
	none: { padding: space.md, paddingTop: 0 },
	patch: {
		backgroundColor: color.code,
		borderColor: color.line,
		borderTopWidth: 1,
	},
	lines: { minWidth: "100%" },
	column: { flexGrow: 1, paddingVertical: space.xs },
	line: { flexDirection: "row", paddingRight: space.lg },
	addedLine: { backgroundColor: color.addedLine },
	removedLine: { backgroundColor: color.removedLine },
	hunkLine: { marginTop: space.xs },
	gutter: { paddingRight: space.md, textAlign: "right", width: 48 },
	marked: { backgroundColor: color.attention },
	held: { backgroundColor: color.selected },
	more: { alignItems: "center", padding: space.md },
});

const lineStyle = {
	added: styles.addedLine,
	removed: styles.removedLine,
	context: null,
	hunk: styles.hunkLine,
} as const;
