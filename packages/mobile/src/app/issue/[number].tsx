import {
	router,
	Stack,
	useFocusEffect,
	useLocalSearchParams,
} from "expo-router";
import { Ellipsis, GitPullRequest } from "lucide-react-native";
import { useCallback, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { IssueDetail } from "#/domain/github-issues";
import { compactRelativeAge } from "#/domain/sidebar-chats";
import { IssueIcon, IssueLabels } from "@/components/issue-marks";
import { Markdown, openLink } from "@/components/markdown";
import { showMenu } from "@/components/menu";
import {
	Button,
	Empty,
	ErrorNote,
	Icon,
	IconButton,
	Loading,
	Press,
	Txt,
} from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { haptic } from "@/lib/haptics";
import { threadForIssue } from "@/lib/issues";
import { color, space } from "@/lib/theme";
import { column } from "@/lib/wide";
import { useApp } from "@/stores/app";
import { openChat } from "@/stores/here";
import { readIssue, startIssueThread, writeIssue } from "@/stores/issues";

const STATE = { open: "Open", closed: "Closed" } as const;

/** One issue: read it, answer it, close it, or put an agent on it. */
export default function IssueScreen() {
	const params = useLocalSearchParams<{ number: string; projectId: string }>();
	const number = Number(params.number);
	const { projects, chats } = useApp();
	const project = projects.find(({ id }) => id === params.projectId);
	const insets = useSafeAreaInsets();
	const [issue, setIssue] = useState<IssueDetail | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [pulling, setPulling] = useState(false);

	const repositoryId = project?.repositoryId;
	const read = useCallback(async () => {
		const from = useApp
			.getState()
			.projects.find(({ id }) => id === params.projectId);
		if (!from || !repositoryId) return;
		setError(null);
		await readIssue(from, number).then(setIssue, (cause) =>
			setError(errorMessage(cause)),
		);
	}, [params.projectId, repositoryId, number]);
	// Also on coming back from writing a comment.
	useFocusEffect(useCallback(() => void read(), [read]));

	const act = async (work: () => Promise<void>) => {
		setBusy(true);
		setError(null);
		try {
			await work();
			haptic("success");
		} catch (cause) {
			setError(errorMessage(cause));
			haptic("failure");
		} finally {
			setBusy(false);
		}
	};
	const open = (chatId: string) => {
		router.dismissTo("/");
		openChat({ id: chatId, projectId: params.projectId });
	};
	const menu = (shown: IssueDetail) => {
		if (!project) return;
		const change = (
			state: "open" | "closed",
			reason?: "completed" | "not_planned",
		) =>
			void act(async () =>
				setIssue(
					await writeIssue(project, {
						action: "state",
						number,
						state,
						...(reason ? { reason } : {}),
					}),
				),
			);
		showMenu({
			title: `#${number}`,
			items: [
				{
					title: "Comment",
					onPress: () =>
						router.push({
							pathname: "/write-issue",
							params: { projectId: project.id, number: String(number) },
						}),
				},
				...(shown.state === "open"
					? [
							{
								title: "Close as done",
								onPress: () => change("closed", "completed"),
							},
							{
								title: "Close as not planned",
								onPress: () => change("closed", "not_planned"),
							},
						]
					: [{ title: "Reopen", onPress: () => change("open") }]),
				{ title: "Open on GitHub", onPress: () => openLink(shown.url) },
			],
		});
	};

	const header = (
		<Stack.Screen
			options={{
				title: `#${params.number}`,
				headerRight: () =>
					issue ? (
						<IconButton
							disabled={busy}
							icon={Ellipsis}
							label="Issue actions"
							onPress={() => menu(issue)}
							testID="issue-actions"
						/>
					) : null,
			}}
		/>
	);
	if (!issue || !project)
		return (
			<View style={styles.screen}>
				{header}
				{error ? (
					<Empty
						action={{ title: "Try again", onPress: () => void read() }}
						detail={error}
						title="Could not load"
					/>
				) : (
					<Loading />
				)}
			</View>
		);
	const thread = threadForIssue(chats, project.id, issue);
	return (
		<View style={styles.screen}>
			{header}
			<ScrollView
				contentContainerStyle={[styles.content, column]}
				refreshControl={
					<RefreshControl
						onRefresh={() => {
							setPulling(true);
							void read().finally(() => setPulling(false));
						}}
						refreshing={pulling}
						tintColor={color.muted}
					/>
				}
				testID="issue-screen"
			>
				<View style={styles.top}>
					<Txt selectable size="title" tone="strong">
						{issue.title}
					</Txt>
					<View style={styles.line}>
						<IssueIcon issue={issue} size={16} />
						<Txt
							numberOfLines={1}
							size="small"
							style={styles.shrink}
							tone="muted"
						>
							{STATE[issue.state]} · {issue.author.login} ·{" "}
							{compactRelativeAge(issue.createdAt)}
						</Txt>
					</View>
					<IssueLabels labels={issue.labels} />
				</View>
				{issue.body.trim() ? (
					<Markdown text={issue.body} />
				) : (
					<Txt tone="muted">No description.</Txt>
				)}
				{issue.linkedPullRequests.length ? (
					<View>
						{issue.linkedPullRequests.map((pull) => (
							<Press
								key={pull.url}
								onPress={() =>
									router.push({
										pathname: "/pull/[number]",
										params: {
											number: String(pull.number),
											projectId: project.id,
										},
									})
								}
								style={styles.pull}
							>
								<Icon
									of={GitPullRequest}
									size={16}
									tint={
										pull.state === "merged"
											? color.merged
											: pull.state === "open"
												? color.success
												: color.failure
									}
								/>
								<Txt numberOfLines={1} size="label" style={styles.shrink}>
									{pull.title}
								</Txt>
								<Txt size="small" tone="muted">
									#{pull.number}
								</Txt>
							</Press>
						))}
					</View>
				) : null}
				{issue.conversation.map((comment) => (
					<View key={comment.id} style={styles.comment}>
						<Txt size="small" tone="muted">
							<Txt size="small" tone="secondary" weight="600">
								{comment.author.login}
							</Txt>{" "}
							· {compactRelativeAge(comment.createdAt)}
						</Txt>
						<Markdown text={comment.body} />
					</View>
				))}
			</ScrollView>
			<View style={[styles.dock, { paddingBottom: insets.bottom + space.sm }]}>
				<View style={[styles.act, column]}>
					{error ? <ErrorNote message={error} /> : null}
					{thread ? (
						<Button
							onPress={() => open(thread.id)}
							testID="open-issue-thread"
							title="Open thread"
						/>
					) : issue.state === "open" ? (
						<Button
							busy={busy}
							onPress={() =>
								void act(async () => {
									const started = await startIssueThread(project, issue);
									if (started) open(started);
								})
							}
							testID="start-issue"
							title="Start an agent"
						/>
					) : (
						<Txt size="label" style={styles.done} tone="muted" weight="600">
							Closed
						</Txt>
					)}
				</View>
			</View>
		</View>
	);
}

const styles = StyleSheet.create({
	screen: { flex: 1 },
	content: { gap: space.xl, padding: space.lg, paddingBottom: space.xl },
	top: { gap: space.sm },
	line: { alignItems: "center", flexDirection: "row", gap: 6 },
	shrink: { flexShrink: 1 },
	pull: {
		alignItems: "center",
		flexDirection: "row",
		gap: space.sm + 2,
		minHeight: 44,
	},
	comment: {
		borderTopColor: color.line,
		borderTopWidth: 1,
		gap: space.sm,
		paddingTop: space.lg,
	},
	dock: {
		backgroundColor: color.background,
		borderTopColor: color.line,
		borderTopWidth: 1,
		paddingHorizontal: space.lg,
		paddingTop: space.sm,
	},
	act: { gap: space.sm },
	done: { padding: space.md, textAlign: "center" },
});
