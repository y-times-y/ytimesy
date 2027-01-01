import { CircleCheck, CircleDot, CircleSlash } from "lucide-react-native";
import { StyleSheet, View } from "react-native";
import type { IssueSummary } from "#/domain/github-issues";
import { color, space } from "@/lib/theme";
import { Icon, Txt } from "./ui";

/** Open, done, or closed without doing it, in GitHub's colours. */
export function IssueIcon({
	issue,
	size = 19,
}: {
	issue: Pick<IssueSummary, "state" | "stateReason">;
	size?: number;
}) {
	if (issue.state === "open")
		return <Icon of={CircleDot} size={size} tint={color.success} />;
	return issue.stateReason === "not_planned" ? (
		<Icon of={CircleSlash} size={size} tint={color.muted} />
	) : (
		<Icon of={CircleCheck} size={size} tint={color.merged} />
	);
}

/** Each label with the colour it has on GitHub. */
export function IssueLabels({ labels }: Pick<IssueSummary, "labels">) {
	if (!labels.length) return null;
	return (
		<View style={styles.labels}>
			{labels.map((label) => (
				<View key={label.name} style={styles.label}>
					<View style={[styles.dot, { backgroundColor: `#${label.color}` }]} />
					<Txt numberOfLines={1} size="tiny" tone="secondary">
						{label.name}
					</Txt>
				</View>
			))}
		</View>
	);
}

const styles = StyleSheet.create({
	labels: {
		columnGap: space.md,
		flexDirection: "row",
		flexWrap: "wrap",
		rowGap: space.xs,
	},
	label: { alignItems: "center", flexDirection: "row", gap: 6 },
	dot: { borderRadius: 4, height: 8, width: 8 },
});
