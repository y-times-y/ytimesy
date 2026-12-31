import { useEffect, useState } from "react";
import { type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import type { SubscriptionProvider } from "#/domain/subscription-accounts";
import { resetsIn } from "@/lib/resets";
import { color, space } from "@/lib/theme";
import { type PlanUsageBar, planUsage } from "@/lib/usage";
import { Txt } from "./ui";

/** From here a bar warns: the window is nearly spent. */
const LOW = 85;
/** What was last read, so a sheet opened again does not start empty. */
const known = new Map<SubscriptionProvider, readonly PlanUsageBar[]>();

/** How much of a plan is used in each of its windows; nothing when it does not say. */
export function UsageBars({
	provider,
	style,
}: {
	provider: SubscriptionProvider;
	style?: StyleProp<ViewStyle>;
}) {
	/** Null until read: its room is kept, so nothing below it moves. */
	const [bars, setBars] = useState(known.get(provider) ?? null);
	useEffect(() => {
		let gone = false;
		planUsage(provider).then(
			(read) => {
				known.set(provider, read);
				if (!gone) setBars(read);
			},
			() => {
				if (!gone) setBars((now) => now ?? []);
			},
		);
		return () => {
			gone = true;
		};
	}, [provider]);
	if (bars === null)
		return (
			<View style={[styles.bars, style]}>
				{["short", "long"].map((id) => (
					<View key={id} style={styles.bar}>
						<Txt size="tiny"> </Txt>
						<View style={styles.track} />
					</View>
				))}
			</View>
		);
	if (!bars.length) return null;
	const now = Date.now();
	return (
		<View style={[styles.bars, style]}>
			{bars.map(({ id, label, usedPercent, resetsAt }) => {
				const used = Math.min(100, Math.max(0, usedPercent));
				const reset = resetsIn(resetsAt, now);
				return (
					<View
						accessibilityLabel={`${label}: ${used}% used${reset ? `, resets ${reset}` : ""}`}
						accessible
						key={id}
						style={styles.bar}
					>
						<View style={styles.words}>
							<Txt size="tiny" tone="secondary">
								{label}
							</Txt>
							<Txt size="tiny" tone={used >= LOW ? "failure" : "muted"}>
								{used}%{reset ? ` · resets ${reset}` : ""}
							</Txt>
						</View>
						<View style={styles.track}>
							<View
								style={[
									styles.used,
									used >= LOW ? styles.low : null,
									{ width: `${used}%` },
								]}
							/>
						</View>
					</View>
				);
			})}
		</View>
	);
}

const styles = StyleSheet.create({
	bars: { flexDirection: "row", gap: space.lg },
	bar: { flex: 1, gap: space.xs + 2 },
	words: { flexDirection: "row", justifyContent: "space-between" },
	track: {
		backgroundColor: color.bubble,
		borderRadius: 2,
		height: 4,
		overflow: "hidden",
	},
	used: { backgroundColor: color.secondary, borderRadius: 2, height: 4 },
	low: { backgroundColor: color.failure },
});
