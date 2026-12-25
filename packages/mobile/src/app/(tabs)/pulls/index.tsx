import { FlashList } from "@shopify/flash-list";
import { router, Stack } from "expo-router";
import {
	CircleCheck,
	CircleDot,
	CircleX,
	GitPullRequest,
} from "lucide-react-native";
import { useCallback, useEffect, useMemo, useState } from "react";
import { RefreshControl, StyleSheet, View } from "react-native";
import type { RepositoryPullRequest } from "#/domain/pull-request-review";
import { compactRelativeAge } from "#/domain/sidebar-chats";
import { Counts } from "@/components/diff";
import { Empty, Icon, Loading, Press, Txt } from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { projectName } from "@/lib/chats";
import { color, space } from "@/lib/theme";
import { readOpenPulls, useApp } from "@/stores/app";

type Listed = { projectId: string; name: string; pull: RepositoryPullRequest };

/** Open pull requests of every project: those waiting on the person first. */
export default function PullsScreen() {
	const { projects, openPulls, pullsLoaded } = useApp();
	const [error, setError] = useState<string | null>(null);
	const [reading, setReading] = useState(false);
	const hasProjects = projects.length > 0;
	const read = useCallback(async () => {
		setReading(true);
		setError(null);
		await readOpenPulls().catch((cause) => setError(errorMessage(cause)));
		setReading(false);
	}, []);
	useEffect(() => {
		if (hasProjects) void read();
	}, [hasProjects, read]);

	const rows = useMemo(
		() =>
			projects
				.flatMap((project) =>
					(openPulls[project.id] ?? []).map(
						(pull): Listed => ({
							projectId: project.id,
							name: projectName(project),
							pull,
						}),
					),
				)
				.sort(
					(a, b) =>
						Number(b.pull.waiting ?? false) - Number(a.pull.waiting ?? false) ||
						Date.parse(b.pull.updatedAt) - Date.parse(a.pull.updatedAt),
				),
		[projects, openPulls],
	);
	return (
		<>
			<Stack.Screen
				options={{
					title: "Pull requests",
					headerLargeTitle: true,
					headerLargeStyle: { backgroundColor: color.background },
					headerLargeTitleShadowVisible: false,
				}}
			/>
			<FlashList
				contentInsetAdjustmentBehavior="automatic"
				data={rows}
				keyExtractor={({ projectId, pull }) => `${projectId}-${pull.number}`}
				ListEmptyComponent={
					<View style={styles.fill}>
						{error ? (
							<Empty
								action={{ title: "Try again", onPress: () => void read() }}
								detail={error}
								title="Could not load"
							/>
						) : pullsLoaded || !hasProjects ? (
							<Empty title="No open pull requests" />
						) : (
							<Loading />
						)}
					</View>
				}
				refreshControl={
					<RefreshControl
						onRefresh={read}
						refreshing={reading && pullsLoaded}
						tintColor={color.muted}
					/>
				}
				renderItem={({ item }) => <PullRow {...item} />}
				testID="pull-list"
			/>
		</>
	);
}

function PullRow({ projectId, name, pull }: Listed) {
	const checks = pull.checks;
	return (
		<Press
			onPress={() =>
				router.push({
					pathname: "/pull/[number]",
					params: { number: String(pull.number), projectId },
				})
			}
			sink={0.985}
			style={styles.row}
			testID={`pull-${pull.number}`}
		>
			<Icon
				of={GitPullRequest}
				size={19}
				tint={pull.draft ? color.muted : color.success}
			/>
			<View style={styles.body}>
				<Txt
					numberOfLines={2}
					size="row"
					tone={pull.waiting ? "strong" : "text"}
					weight={pull.waiting ? "600" : undefined}
				>
					{pull.title}
				</Txt>
				<View style={styles.meta}>
					<Txt
						numberOfLines={1}
						size="small"
						style={styles.shrink}
						tone="muted"
					>
						{name} #{pull.number} · {compactRelativeAge(pull.updatedAt)}
					</Txt>
					{checks ? (
						<Icon
							of={
								checks.failed
									? CircleX
									: checks.pending
										? CircleDot
										: CircleCheck
							}
							size={13}
							tint={
								checks.failed
									? color.failure
									: checks.pending
										? color.muted
										: color.success
							}
						/>
					) : null}
					{pull.additions !== undefined ? (
						<Counts
							additions={pull.additions}
							deletions={pull.deletions ?? 0}
						/>
					) : null}
				</View>
			</View>
			{pull.waiting ? <View style={styles.badge} /> : null}
		</Press>
	);
}

const styles = StyleSheet.create({
	fill: { minHeight: 420 },
	row: {
		alignItems: "center",
		flexDirection: "row",
		gap: space.md,
		minHeight: 64,
		paddingHorizontal: space.lg,
		paddingVertical: space.md,
	},
	body: { flex: 1, gap: space.xs },
	meta: { alignItems: "center", flexDirection: "row", gap: space.sm },
	shrink: { flexShrink: 1 },
	badge: {
		backgroundColor: color.attention,
		borderRadius: 4,
		height: 8,
		width: 8,
	},
});
