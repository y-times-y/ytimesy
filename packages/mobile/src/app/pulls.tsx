import { FlashList } from "@shopify/flash-list";
import { router } from "expo-router";
import { CircleCheck, CircleX, Search } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useState } from "react";
import { RefreshControl, StyleSheet, TextInput, View } from "react-native";
import { compactRelativeAge } from "#/domain/sidebar-chats";
import { Counts } from "@/components/diff";
import { IssueLabels } from "@/components/issue-marks";
import { Avatar, PullIcon, StateMark } from "@/components/pull-marks";
import { Empty, Icon, Loading, Press, Txt } from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { haptic } from "@/lib/haptics";
import { type PullRow, pullRows } from "@/lib/pulls";
import { color, space } from "@/lib/theme";
import { column } from "@/lib/wide";
import { useApp } from "@/stores/app";
import { type PullState, readPulls, usePulls } from "@/stores/pulls";

const STATES = [
	{ id: "open", title: "Open" },
	{ id: "merged", title: "Merged" },
	{ id: "closed", title: "Closed" },
] as const satisfies readonly { id: PullState; title: string }[];

/** Pull requests of every project: those waiting on the person first. */
export default function PullsScreen() {
	const { projects, openPulls, pullsLoaded } = useApp();
	const [state, setState] = useState<PullState>("open");
	const ended = usePulls((lists) =>
		state === "open" ? undefined : lists[state],
	);
	const read = state === "open" ? (pullsLoaded ? openPulls : undefined) : ended;
	const [query, setQuery] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [pulling, setPulling] = useState(false);
	const hasProjects = projects.some(
		({ installationId, repositoryId }) => installationId && repositoryId,
	);
	const load = useCallback(async () => {
		setError(null);
		await readPulls(state).catch((cause) => setError(errorMessage(cause)));
	}, [state]);
	useEffect(() => {
		if (hasProjects) void load();
	}, [hasProjects, load]);
	const rows = useMemo(
		() => pullRows(projects, read ?? {}, query),
		[projects, read, query],
	);
	return (
		<View style={styles.screen}>
			<View style={[styles.top, column]}>
				<View style={styles.search}>
					<Icon of={Search} size={17} tint={color.muted} />
					<TextInput
						accessibilityLabel="Search pull requests"
						autoCorrect={false}
						clearButtonMode="while-editing"
						keyboardAppearance="dark"
						maxFontSizeMultiplier={1.4}
						onChangeText={setQuery}
						placeholder="Search"
						placeholderTextColor={color.muted}
						returnKeyType="search"
						selectionColor={color.link}
						style={styles.input}
						value={query}
					/>
				</View>
				{STATES.map(({ id, title }) => (
					<Press
						accessibilityState={{ selected: id === state }}
						key={id}
						onPress={() => {
							haptic("select");
							setState(id);
						}}
						style={[styles.state, id === state ? styles.stateOn : null]}
						testID={`pulls-${id}`}
					>
						<Txt
							size="small"
							tone={id === state ? "strong" : "secondary"}
							weight="500"
						>
							{title}
						</Txt>
					</Press>
				))}
			</View>
			<FlashList
				data={rows}
				keyboardDismissMode="on-drag"
				keyboardShouldPersistTaps="handled"
				keyExtractor={({ projectId, pull }) => `${projectId}-${pull.number}`}
				ListEmptyComponent={
					<View style={styles.fill}>
						{error ? (
							<Empty
								action={{ title: "Try again", onPress: () => void load() }}
								detail={error}
								title="Could not load"
							/>
						) : read || !hasProjects ? (
							<Empty
								title={
									query.trim()
										? "No pull requests match"
										: `No ${state} pull requests`
								}
							/>
						) : (
							<Loading />
						)}
					</View>
				}
				refreshControl={
					<RefreshControl
						onRefresh={() => {
							setPulling(true);
							void load().finally(() => setPulling(false));
						}}
						refreshing={pulling}
						tintColor={color.muted}
					/>
				}
				renderItem={({ item }) => <Row {...item} />}
				testID="pull-list"
			/>
		</View>
	);
}

const REVIEW = {
	approved: { icon: CircleCheck, tint: color.success, text: "Approved" },
	changes: { icon: CircleX, tint: color.failure, text: "Changes asked" },
} as const;

function Row({ projectId, name, pull }: PullRow) {
	const { checks, review } = pull;
	const verdict =
		review && review.kind !== "requested" ? REVIEW[review.kind] : null;
	return (
		<Press
			onPress={() =>
				router.push({
					pathname: "/pull/[number]",
					params: { number: String(pull.number), projectId },
				})
			}
			sink={0.985}
			style={[styles.row, column]}
			testID={`pull-${pull.number}`}
		>
			<PullIcon state={pull.draft ? "draft" : pull.state} />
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
					<Avatar
						person={{ login: pull.author, avatarUrl: pull.authorAvatarUrl }}
						size={16}
					/>
					<Txt
						numberOfLines={1}
						size="small"
						style={styles.shrink}
						tone="muted"
					>
						{name} #{pull.number} · {compactRelativeAge(pull.updatedAt)}
					</Txt>
					{pull.additions !== undefined ? (
						<Counts
							additions={pull.additions}
							deletions={pull.deletions ?? 0}
						/>
					) : null}
				</View>
				{pull.state === "open" && (checks || verdict) ? (
					<View style={styles.marks}>
						{checks ? (
							<View style={styles.meta}>
								<StateMark
									size={14}
									state={
										checks.failed
											? "failed"
											: checks.pending
												? "pending"
												: "passed"
									}
								/>
								<Txt size="small" tone="secondary">
									{checks.failed
										? `${checks.failed} failing`
										: checks.pending
											? `${checks.pending} running`
											: "Checks passed"}
								</Txt>
							</View>
						) : null}
						{verdict ? (
							<View style={styles.meta}>
								<Icon of={verdict.icon} size={14} tint={verdict.tint} />
								<Txt size="small" tone="secondary">
									{verdict.text}
								</Txt>
							</View>
						) : null}
					</View>
				) : null}
				<IssueLabels labels={pull.labels} />
			</View>
			{pull.waiting ? <View style={styles.badge} /> : null}
		</Press>
	);
}

const styles = StyleSheet.create({
	screen: { flex: 1 },
	top: {
		alignItems: "center",
		flexDirection: "row",
		gap: space.sm,
		paddingBottom: space.sm,
		paddingHorizontal: space.lg,
	},
	search: {
		alignItems: "center",
		backgroundColor: color.raised,
		borderRadius: 20,
		flex: 1,
		flexDirection: "row",
		gap: space.sm,
		height: 40,
		paddingHorizontal: space.md,
	},
	input: {
		color: color.text,
		flex: 1,
		fontSize: 16,
		height: 40,
		paddingVertical: 0,
	},
	state: {
		borderColor: color.line,
		borderRadius: 17,
		borderWidth: 1,
		height: 34,
		justifyContent: "center",
		paddingHorizontal: space.md,
	},
	stateOn: { backgroundColor: color.selected, borderColor: color.faint },
	fill: { minHeight: 420 },
	row: {
		flexDirection: "row",
		gap: space.md,
		minHeight: 64,
		paddingHorizontal: space.lg,
		paddingVertical: space.md,
	},
	body: { flex: 1, gap: space.xs },
	meta: { alignItems: "center", flexDirection: "row", gap: 6 },
	marks: { flexDirection: "row", gap: space.md },
	shrink: { flexShrink: 1 },
	badge: {
		alignSelf: "center",
		backgroundColor: color.attention,
		borderRadius: 4,
		height: 8,
		width: 8,
	},
});
