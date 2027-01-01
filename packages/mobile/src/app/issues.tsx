import { FlashList } from "@shopify/flash-list";
import { router, Stack } from "expo-router";
import { Plus, Search } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useState } from "react";
import { RefreshControl, StyleSheet, TextInput, View } from "react-native";
import type { IssueState } from "#/domain/github-issues";
import { compactRelativeAge } from "#/domain/sidebar-chats";
import { IssueIcon, IssueLabels } from "@/components/issue-marks";
import { Empty, Icon, IconButton, Loading, Press, Txt } from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { haptic } from "@/lib/haptics";
import { type IssueRow, issueRows } from "@/lib/issues";
import { color, space } from "@/lib/theme";
import { column } from "@/lib/wide";
import { useApp } from "@/stores/app";
import { readIssues, useIssues, withIssues } from "@/stores/issues";

const STATES = [
	{ id: "open", title: "Open" },
	{ id: "closed", title: "Closed" },
] as const satisfies readonly { id: IssueState; title: string }[];

/** Issues of every project: those assigned to the person first. */
export default function IssuesScreen() {
	const projects = useApp((state) => state.projects);
	const [state, setState] = useState<IssueState>("open");
	const read = useIssues((lists) => lists[state]);
	const [query, setQuery] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [pulling, setPulling] = useState(false);
	const hasProjects = withIssues(projects).length > 0;
	const load = useCallback(async () => {
		setError(null);
		await readIssues(state).catch((cause) => setError(errorMessage(cause)));
	}, [state]);
	useEffect(() => {
		if (hasProjects) void load();
	}, [hasProjects, load]);
	const rows = useMemo(
		() => issueRows(projects, read ?? {}, query),
		[projects, read, query],
	);
	return (
		<View style={styles.screen}>
			<Stack.Screen
				options={{
					headerRight: () =>
						hasProjects ? (
							<IconButton
								icon={Plus}
								label="New issue"
								onPress={() => router.push("/write-issue")}
								testID="new-issue"
							/>
						) : null,
				}}
			/>
			<View style={[styles.top, column]}>
				<View style={styles.search}>
					<Icon of={Search} size={17} tint={color.muted} />
					<TextInput
						accessibilityLabel="Search issues"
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
						testID={`issues-${id}`}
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
				keyExtractor={({ projectId, issue }) => `${projectId}-${issue.number}`}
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
								title={query.trim() ? "No issues match" : `No ${state} issues`}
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
				testID="issue-list"
			/>
		</View>
	);
}

function Row({ projectId, name, issue }: IssueRow) {
	return (
		<Press
			onPress={() =>
				router.push({
					pathname: "/issue/[number]",
					params: { number: String(issue.number), projectId },
				})
			}
			sink={0.985}
			style={[styles.row, column]}
			testID={`issue-${issue.number}`}
		>
			<IssueIcon issue={issue} />
			<View style={styles.body}>
				<Txt
					numberOfLines={2}
					size="row"
					tone={issue.waiting ? "strong" : "text"}
					weight={issue.waiting ? "600" : undefined}
				>
					{issue.title}
				</Txt>
				<Txt numberOfLines={1} size="small" tone="muted">
					{name} #{issue.number} · {compactRelativeAge(issue.updatedAt)}
				</Txt>
				<IssueLabels labels={issue.labels} />
			</View>
			{issue.waiting ? <View style={styles.badge} /> : null}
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
	badge: {
		alignSelf: "center",
		backgroundColor: color.attention,
		borderRadius: 4,
		height: 8,
		width: 8,
	},
});
