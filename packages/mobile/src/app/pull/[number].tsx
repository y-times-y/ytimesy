import {
	router,
	Stack,
	useFocusEffect,
	useLocalSearchParams,
} from "expo-router";
import {
	ChevronRight,
	Ellipsis,
	GitMerge,
	ListChecks,
	MessageSquare,
	RotateCw,
} from "lucide-react-native";
import { useCallback, useMemo, useState } from "react";
import {
	ActivityIndicator,
	RefreshControl,
	ScrollView,
	StyleSheet,
	View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
	groupReviewThreads,
	type PullRequestCheck,
	type PullRequestDetail,
	type PullRequestTask,
} from "#/domain/pull-request-review";
import { compactRelativeAge } from "#/domain/sidebar-chats";
import { Counts, FileDiff } from "@/components/diff";
import { IssueLabels } from "@/components/issue-marks";
import { Markdown, openLink } from "@/components/markdown";
import { confirm, showMenu } from "@/components/menu";
import { Clipped, PullComment } from "@/components/pull-comment";
import { PullIcon, StateMark } from "@/components/pull-marks";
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
import { type Chat, isRunning } from "@/lib/chats";
import { haptic } from "@/lib/haptics";
import {
	canMerge,
	lineKey,
	mergesWithApproval,
	nextStep,
	pullStatus,
	type StatusLine,
	sideOf,
	threadsForPull,
} from "@/lib/pulls";
import { color, mono, radius, space } from "@/lib/theme";
import type { DiffLine } from "@/lib/timeline";
import { column } from "@/lib/wide";
import { useApp } from "@/stores/app";
import { openChat } from "@/stores/here";
import {
	approveAndMerge,
	pullKey,
	readPull,
	startPullThread,
	usePulls,
	writePull,
} from "@/stores/pulls";

const OPEN_AT_MOST = 4;
/** While checks run, the page keeps up with them. */
const READ_AGAIN_MS = 20_000;
const STATE = {
	open: "Open",
	draft: "Draft",
	merged: "Merged",
	closed: "Closed",
} as const;
type Tab = "talk" | "files" | "checks";

/** One pull request: whether it can merge, what was said, its code, and the next thing to do. */
export default function PullScreen() {
	const params = useLocalSearchParams<{ number: string; projectId: string }>();
	const number = Number(params.number);
	const key = pullKey(params.projectId, number);
	const { projects, chats } = useApp();
	const project = projects.find(({ id }) => id === params.projectId);
	const pull = usePulls(({ details }) => details[key]);
	const written = usePulls(({ drafts }) => drafts[key]?.comments);
	const insets = useSafeAreaInsets();
	const [tab, setTab] = useState<Tab>("talk");
	const [error, setError] = useState<string | null>(null);
	/** What is being done: only its own button spins. */
	const [busy, setBusy] = useState<string | null>(null);
	const [pulling, setPulling] = useState(false);

	const repositoryId = project?.repositoryId;
	const read = useCallback(async () => {
		const from = useApp
			.getState()
			.projects.find(({ id }) => id === params.projectId);
		if (!from || !repositoryId) return;
		setError(null);
		await readPull(from, number).catch((cause) =>
			setError(errorMessage(cause)),
		);
	}, [params.projectId, repositoryId, number]);
	const unsettled =
		pull?.state === "open" &&
		(pull.mergeable === null ||
			pull.checks.some(({ state }) => state === "pending"));
	useFocusEffect(useCallback(() => void read(), [read]));
	useFocusEffect(
		useCallback(() => {
			if (!unsettled) return;
			const again = setInterval(() => void read(), READ_AGAIN_MS);
			return () => clearInterval(again);
		}, [read, unsettled]),
	);

	/** Lines with a comment, sent or still to send, per file. */
	const marked = useMemo(() => {
		const files = new Map<string, Set<string>>();
		for (const { path, line, side } of [
			...(pull?.conversation ?? []),
			...(written ?? []),
		]) {
			if (!path || !line) continue;
			files.set(path, (files.get(path) ?? new Set()).add(lineKey(side, line)));
		}
		return files;
	}, [pull, written]);
	const onLine = useCallback(
		(path: string, line: DiffLine) =>
			router.push({
				pathname: "/write-pull",
				params: {
					projectId: params.projectId,
					number: String(number),
					path,
					line: String(line.number),
					side: sideOf(line.kind),
					code: line.text,
				},
			}),
		[params.projectId, number],
	);

	const header = (
		<Stack.Screen
			options={{
				title: `#${params.number}`,
				headerRight: () =>
					pull ? (
						<IconButton
							disabled={busy !== null}
							icon={Ellipsis}
							label="Pull request actions"
							onPress={() => menu(pull)}
							testID="pull-actions"
						/>
					) : null,
			}}
		/>
	);

	const act = async (name: string, work: () => Promise<unknown>) => {
		setBusy(name);
		setError(null);
		try {
			await work();
			haptic("success");
		} catch (cause) {
			setError(errorMessage(cause));
			haptic("failure");
		} finally {
			setBusy(null);
		}
	};
	const open = (chatId: string) => {
		router.dismissTo("/");
		openChat({ id: chatId, projectId: params.projectId });
	};
	if (!pull || !project)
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

	const threads = threadsForPull(chats, project.id, pull);
	const step = nextStep(pull);
	const live = pull.state === "open" || pull.state === "draft";
	const own = pull.viewer?.toLowerCase() === pull.author.toLowerCase();
	const write = (more: Record<string, string> = {}) =>
		router.push({
			pathname: "/write-pull",
			params: { projectId: project.id, number: String(number), ...more },
		});
	const start = (task: PullRequestTask) =>
		act(task, async () => {
			const started = await startPullThread(
				project,
				pull,
				task,
				task === "fix" ? threads.work : undefined,
			);
			if (started) open(started);
		});
	const approves = mergesWithApproval(pull);
	const merge = () => {
		const waits = pullStatus(pull).filter(
			({ state }) => state === "failed" || state === "pending",
		);
		confirm({
			title: `${approves ? "Approve and merge" : "Merge"} #${number} into ${pull.base}?`,
			detail: waits.length
				? `${waits.map(({ text }) => text).join(". ")}.`
				: undefined,
			action: approves ? "Approve and merge" : "Merge",
			onConfirm: () =>
				void act("merge", () =>
					approves
						? approveAndMerge(project, pull)
						: writePull(project, number, {
								action: "merge",
								headSha: pull.headSha,
							}),
				),
		});
	};
	const setState = (state: "open" | "closed") =>
		void act("state", () =>
			writePull(project, number, { action: "state", state }),
		);
	function menu(shown: PullRequestDetail) {
		showMenu({
			title: `#${number}`,
			items: [
				{ title: "Comment", onPress: () => write() },
				...(live
					? [
							threads.review
								? {
										title: "Open the agent's review",
										onPress: () => open(threads.review?.id ?? ""),
									}
								: {
										title: "Review with an agent",
										onPress: () => void start("review"),
									},
						]
					: []),
				// Something is wrong with it, yet GitHub would take it.
				...(step === "fix" && canMerge(shown)
					? [{ title: "Merge anyway", onPress: merge }]
					: []),
				{ title: "Open on GitHub", onPress: () => openLink(shown.url) },
				...(live
					? [
							{
								title: "Close pull request",
								danger: true,
								onPress: () =>
									confirm({
										title: `Close #${number}?`,
										action: "Close",
										danger: true,
										onConfirm: () => setState("closed"),
									}),
							},
						]
					: shown.state === "closed"
						? [{ title: "Reopen", onPress: () => setState("open") }]
						: []),
			],
		});
	}

	const conversation = groupReviewThreads(pull.conversation);
	const tabs = [
		{ id: "talk", title: "Conversation", count: conversation.length },
		{ id: "files", title: "Files", count: pull.changedFiles },
		{ id: "checks", title: "Checks", count: pull.checks.length },
	] as const satisfies readonly { id: Tab; title: string; count: number }[];
	const pending = written?.length ?? 0;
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
				stickyHeaderIndices={[1]}
				testID="pull-screen"
			>
				<View style={styles.top}>
					<Txt selectable size="title" tone="strong">
						{pull.title}
					</Txt>
					<View style={styles.line}>
						<PullIcon size={16} state={pull.state} />
						<Txt
							numberOfLines={1}
							size="small"
							style={styles.shrink}
							tone="muted"
						>
							{STATE[pull.state]} · {pull.author} ·{" "}
							{compactRelativeAge(pull.createdAt)}
						</Txt>
						<Counts additions={pull.additions} deletions={pull.deletions} />
					</View>
					<Txt numberOfLines={1} size="tiny" style={styles.branch} tone="muted">
						{pull.head} → {pull.base}
					</Txt>
					<IssueLabels labels={pull.labels ?? []} />
				</View>
				{/* The one that stays at the top loses its own layout: the row is inside it. */}
				<View>
					<View style={styles.tabs}>
						{tabs.map(({ id, title, count }) => (
							<Press
								accessibilityRole="tab"
								accessibilityState={{ selected: id === tab }}
								key={id}
								onPress={() => {
									haptic("select");
									setTab(id);
								}}
								sink={1}
								style={[styles.tab, id === tab ? styles.tabOn : null]}
								testID={`pull-tab-${id}`}
							>
								<Txt
									size="label"
									tone={id === tab ? "strong" : "muted"}
									weight="500"
								>
									{title}
								</Txt>
								{count ? (
									<Txt size="tiny" tone="muted">
										{count}
									</Txt>
								) : null}
							</Press>
						))}
					</View>
				</View>
				{tab === "talk" ? (
					<View style={styles.pane}>
						{live || threads.work ? (
							<View style={styles.status}>
								{threads.work ? (
									<Thread
										chat={threads.work}
										onPress={() => open(threads.work?.id ?? "")}
									/>
								) : null}
								{live
									? pullStatus(pull).map((line) => (
											<Status
												key={line.about}
												line={line}
												onPress={
													line.about === "checks" && pull.checks.length
														? () => setTab("checks")
														: undefined
												}
											/>
										))
									: null}
							</View>
						) : null}
						{pull.body.trim() ? (
							<Clipped long={pull.body.length > 1_500}>
								<Markdown text={pull.body} />
							</Clipped>
						) : (
							<Txt size="label" tone="muted">
								No description.
							</Txt>
						)}
						{conversation.map((entry) => (
							<PullComment
								entry={entry}
								key={entry.id}
								onReply={() =>
									write(
										entry.kind === "inline" && entry.databaseId
											? { reply: String(entry.databaseId) }
											: {},
									)
								}
								onResolve={
									entry.thread
										? () =>
												void act("resolve", () =>
													writePull(project, number, {
														action: "resolve-thread",
														threadId: entry.thread?.id ?? "",
														resolved: !entry.thread?.resolved,
													}),
												)
										: undefined
								}
							/>
						))}
					</View>
				) : tab === "files" ? (
					<View style={styles.files}>
						{pull.files.map((file) => (
							<FileDiff
								change={file}
								key={file.path}
								marked={marked.get(file.path)}
								onLine={live ? onLine : undefined}
								startsOpen={pull.files.length <= OPEN_AT_MOST}
							/>
						))}
					</View>
				) : (
					<View style={styles.checks}>
						{pull.checks.length ? (
							pull.checks.map((check) => (
								<Check
									busy={busy === `check-${check.job?.jobId}`}
									check={check}
									key={`${check.name}-${check.url}`}
									onAgain={(jobId) =>
										void act(`check-${jobId}`, () =>
											writePull(project, number, {
												action: "rerun",
												target: { jobId },
											}),
										)
									}
								/>
							))
						) : (
							<Txt size="label" style={styles.none} tone="muted">
								No checks ran on this pull request.
							</Txt>
						)}
					</View>
				)}
			</ScrollView>
			<View style={[styles.dock, { paddingBottom: insets.bottom + space.sm }]}>
				<View style={[styles.act, column]}>
					{error ? <ErrorNote message={error} /> : null}
					<View style={styles.buttons}>
						<Button
							disabled={busy !== null}
							icon={
								<Icon
									of={own || !live ? MessageSquare : ListChecks}
									tint={color.text}
								/>
							}
							kind="quiet"
							onPress={() => write(live ? { review: "1" } : {})}
							style={step ? styles.second : styles.grow}
							testID="review"
							title={
								pending
									? `Review · ${pending}`
									: own || !live
										? "Comment"
										: "Review"
							}
						/>
						{step === "fix" && threads.work && isRunning(threads.work) ? (
							<Button
								onPress={() => open(threads.work?.id ?? "")}
								style={styles.grow}
								testID="open-pull-thread"
								title="Open thread"
							/>
						) : step === "fix" ? (
							<Button
								busy={busy === "fix"}
								disabled={busy !== null}
								onPress={() => void start("fix")}
								style={styles.grow}
								testID="fix"
								title="Fix with an agent"
							/>
						) : step === "ready" ? (
							<Button
								busy={busy === "ready"}
								disabled={busy !== null}
								onPress={() =>
									void act("ready", () =>
										writePull(project, number, { action: "ready" }),
									)
								}
								style={styles.grow}
								testID="ready"
								title="Ready for review"
							/>
						) : step ? (
							<Button
								busy={busy === "merge"}
								disabled={busy !== null || (step === "blocked" && !approves)}
								icon={<Icon of={GitMerge} tint={color.onPrimary} />}
								onPress={merge}
								style={styles.grow}
								testID="merge"
								title={approves ? "Approve and merge" : "Merge"}
							/>
						) : null}
					</View>
				</View>
			</View>
		</View>
	);
}

function Status({ line, onPress }: { line: StatusLine; onPress?: () => void }) {
	return (
		<Press
			disabled={!onPress}
			onPress={onPress}
			quietlyDisabled
			sink={0.99}
			style={styles.row}
			testID={`status-${line.about}`}
		>
			<StateMark state={line.state} />
			<Txt numberOfLines={1} size="label" style={styles.grow}>
				{line.text}
			</Txt>
			{onPress ? <Icon of={ChevronRight} size={16} tint={color.faint} /> : null}
		</Press>
	);
}

/** The agent's thread on it. */
function Thread({ chat, onPress }: { chat: Chat; onPress: () => void }) {
	return (
		<Press
			onPress={onPress}
			sink={0.99}
			style={styles.row}
			testID="pull-thread"
		>
			{isRunning(chat) ? (
				<ActivityIndicator
					color={color.attention}
					size="small"
					style={styles.spinner}
				/>
			) : (
				<Icon of={MessageSquare} tint={color.secondary} />
			)}
			<Txt numberOfLines={1} size="label" style={styles.grow}>
				{chat.title}
			</Txt>
			<Icon of={ChevronRight} size={16} tint={color.faint} />
		</Press>
	);
}

function Check({
	check,
	busy,
	onAgain,
}: {
	check: PullRequestCheck;
	busy: boolean;
	onAgain: (jobId: number) => void;
}) {
	const { url, job } = check;
	return (
		<View style={styles.check}>
			<Press
				accessibilityLabel={`${check.name}, ${check.state}`}
				disabled={!url}
				onPress={url ? () => openLink(url) : undefined}
				quietlyDisabled
				sink={0.99}
				style={styles.checkName}
			>
				<StateMark state={check.state} />
				<Txt numberOfLines={1} size="label" style={styles.grow}>
					{check.name}
				</Txt>
			</Press>
			{busy ? (
				<ActivityIndicator color={color.muted} style={styles.again} />
			) : job && check.state === "failed" ? (
				<IconButton
					icon={RotateCw}
					label={`Run ${check.name} again`}
					onPress={() => onAgain(job.jobId)}
					size={17}
					tint={color.secondary}
				/>
			) : null}
		</View>
	);
}

const styles = StyleSheet.create({
	screen: { flex: 1 },
	content: { paddingBottom: space.xl },
	top: {
		gap: space.sm,
		paddingBottom: space.sm,
		paddingHorizontal: space.lg,
		paddingTop: space.lg,
	},
	line: { alignItems: "center", flexDirection: "row", gap: 6 },
	shrink: { flexShrink: 1 },
	branch: { fontFamily: mono },
	tabs: {
		backgroundColor: color.background,
		borderBottomColor: color.line,
		borderBottomWidth: 1,
		flexDirection: "row",
		gap: space.xl - 4,
		paddingHorizontal: space.lg,
	},
	tab: {
		alignItems: "center",
		borderBottomColor: "transparent",
		borderBottomWidth: 2,
		flexDirection: "row",
		gap: 6,
		height: 44,
		marginBottom: -1,
	},
	tabOn: { borderBottomColor: color.strong },
	pane: { gap: space.xl, padding: space.lg },
	files: { gap: space.md, padding: space.lg },
	checks: { paddingHorizontal: space.lg, paddingVertical: space.sm },
	none: { paddingVertical: space.md },
	status: {
		backgroundColor: color.surface,
		borderColor: color.line,
		borderCurve: "continuous",
		borderRadius: radius.lg,
		borderWidth: 1,
		overflow: "hidden",
		paddingVertical: space.xs,
	},
	row: {
		alignItems: "center",
		flexDirection: "row",
		gap: space.md,
		minHeight: 44,
		paddingHorizontal: space.md + 2,
	},
	spinner: { width: 18 },
	check: { alignItems: "center", flexDirection: "row", minHeight: 44 },
	checkName: {
		alignItems: "center",
		flex: 1,
		flexDirection: "row",
		gap: space.md,
		minHeight: 44,
	},
	again: { width: 36 },
	grow: { flex: 1 },
	dock: {
		backgroundColor: color.background,
		borderTopColor: color.line,
		borderTopWidth: 1,
		paddingHorizontal: space.lg,
		paddingTop: space.sm,
	},
	act: { gap: space.sm },
	buttons: { flexDirection: "row", gap: space.sm },
	second: { minWidth: 120 },
});
