import { FlashList, type FlashListRef } from "@shopify/flash-list";
import { router } from "expo-router";
import {
	AppWindow,
	Archive,
	ArrowDown,
	ChevronDown,
	Ellipsis,
	FileDiff,
	Folder,
	Globe,
	Share as ShareIcon,
	SquarePen,
	SquareTerminal,
} from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import {
	ActivityIndicator,
	AppState,
	type NativeScrollEvent,
	type NativeSyntheticEvent,
	Share,
	StyleSheet,
	View,
} from "react-native";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, {
	FadeIn,
	FadeOut,
	useAnimatedStyle,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useStore } from "zustand";
import { childTaskPublicItems } from "#/domain/child-task-activity";
import { liveStepLabel, liveStepOf } from "#/domain/live-step";
import { threadColor } from "#/domain/thread-color";
import { startingTurnLabel } from "#/domain/turn-phase";
import { Bar } from "@/components/bar";
import { Spinner, YMark } from "@/components/brand";
import { archiveChat } from "@/components/chat-row";
import { Composer } from "@/components/composer";
import { openLink } from "@/components/markdown";
import { type MenuItem, showMenu } from "@/components/menu";
import { TimelineRowView } from "@/components/timeline-row";
import {
	Empty,
	ErrorNote,
	Icon,
	IconButton,
	Loading,
	Press,
	Txt,
} from "@/components/ui";
import {
	type Chat,
	canStartIn,
	chatLabel,
	elapsed,
	projectName,
} from "@/lib/chats";
import { chatWebUrl } from "@/lib/links";
import { openSheet } from "@/lib/open-sheet";
import { color, space } from "@/lib/theme";
import { isStepRunning, type TimelineRow } from "@/lib/timeline";
import { column } from "@/lib/wide";
import { markSeen, useApp } from "@/stores/app";
import { type ChatHandle, type ChatState, chatFor } from "@/stores/chat";
import { nameChat, newThread } from "@/stores/here";

/** Farther than this from the end, new text no longer pulls the reader down. */
const NEAR_END = 120;
/** Drawn in the first frame: a screenful, so a chat never opens half empty. */
const FIRST_ROWS = 10;

export function ChatView({
	projectId,
	chatId,
	autoFocus,
}: {
	projectId: string;
	/** Null for a thread that has not started. */
	chatId: string | null;
	autoFocus: boolean;
}) {
	// Kept while the screen lives: a new thread gets its id without a new screen.
	const [chat] = useState(() => chatFor(projectId, chatId));
	const state = useStore(chat.store);
	const listed = useApp(({ chats }) =>
		chats.find(({ id }) => id === state.sessionId),
	);
	const project = useApp(({ projects }) =>
		projects.find(({ id }) => id === projectId),
	);
	const insets = useSafeAreaInsets();
	// The screen ends at the window's edge, so it gives up what the keyboard
	// covers, frame by frame, less the home indicator's space it covers too.
	const keyboard = useReanimatedKeyboardAnimation();
	const spare = Math.max(insets.bottom - space.sm, 0);
	const aboveKeyboard = useAnimatedStyle(() => ({
		paddingBottom: Math.max(
			-keyboard.height.value - spare * keyboard.progress.value,
			0,
		),
	}));

	useEffect(() => {
		const leave = chat.view();
		const change = AppState.addEventListener("change", (next) => {
			if (next === "active") chat.wake();
			else if (next === "background") chat.sleep();
		});
		return () => {
			change.remove();
			leave();
		};
	}, [chat]);
	const { sessionId } = state;
	useEffect(() => {
		if (sessionId) nameChat(sessionId);
	}, [sessionId]);
	const updatedAt = listed?.updatedAt;
	// biome-ignore lint/correctness/useExhaustiveDependencies: read again at each new reply
	useEffect(() => {
		if (listed) markSeen(listed);
	}, [listed?.id, updatedAt]);

	return (
		<View style={styles.screen}>
			<Bar
				actions={
					sessionId ? (
						<>
							{!project || canStartIn(project) ? (
								<IconButton
									icon={SquarePen}
									label="New thread"
									onPress={() => newThread(projectId)}
									testID="new-thread"
								/>
							) : null}
							<IconButton
								icon={Ellipsis}
								label="Thread actions"
								onPress={() => chatMenu(chat, listed)}
								testID="chat-menu"
							/>
						</>
					) : null
				}
			>
				{sessionId ? (
					<Title chat={listed} project={projectName(project)} state={state} />
				) : (
					<ProjectTitle name={projectName(project)} />
				)}
			</Bar>
			<Animated.View style={[styles.screen, aboveKeyboard]}>
				<Transcript
					chat={chat}
					since={listed?.workingSince ?? null}
					state={state}
				/>
				<Composer autoFocus={autoFocus} bottom={insets.bottom} chat={chat} />
			</Animated.View>
		</View>
	);
}

/** A thread not started yet: the project it will be in, to change by a tap. */
function ProjectTitle({ name }: { name: string }) {
	return (
		<Press
			accessibilityLabel={`Project: ${name}`}
			hitSlop={8}
			onPress={() => openSheet("/new")}
			style={styles.titleLine}
			testID="choose-project"
		>
			<Txt
				numberOfLines={1}
				size="label"
				style={styles.shrink}
				tone="strong"
				weight="600"
			>
				{name}
			</Txt>
			<Icon of={ChevronDown} size={15} tint={color.muted} />
		</Press>
	);
}

function Title({
	chat,
	project,
	state,
}: {
	chat: Chat | undefined;
	project: string;
	state: ChatState;
}) {
	const agent = chat?.role === "y2";
	const branch = chat?.workingBranch ?? state.branch;
	const detail = [
		agent || !chat ? project : chatLabel(project, chat),
		agent ? null : branch,
		chat?.deviceId ? chat.computerName : null,
	]
		.filter(Boolean)
		.join(" · ");
	return (
		<View accessibilityRole="header" accessible style={styles.title}>
			<View style={styles.titleLine}>
				<YMark
					size={14}
					tint={agent || !chat ? undefined : threadColor(chat)}
				/>
				<Txt
					numberOfLines={1}
					size="label"
					style={styles.shrink}
					tone="strong"
					weight="600"
				>
					{agent ? "Super agent" : (chat?.title ?? "New thread")}
				</Txt>
			</View>
			<Txt numberOfLines={1} size="tiny" tone="muted">
				{state.connected ? detail : "Reconnecting…"}
			</Txt>
		</View>
	);
}

function chatMenu(chat: ChatHandle, listed: Chat | undefined) {
	const { projectId, sessionId } = chat.store.getState();
	if (!sessionId) return;
	const url = chatWebUrl(projectId, sessionId);
	const computer = chat.place();
	const views: readonly MenuItem[] = [
		{
			title: "Changes",
			icon: FileDiff,
			onPress: () =>
				router.push({
					pathname: "/changes",
					params: { projectId, chatId: sessionId },
				}),
		},
		{
			title: "Files",
			icon: Folder,
			onPress: () =>
				router.push({
					pathname: "/files",
					params: { projectId, chatId: sessionId },
				}),
		},
		{
			title: "Preview",
			icon: AppWindow,
			onPress: () =>
				openSheet({
					pathname: "/preview",
					params: { projectId, chatId: sessionId },
				}),
		},
		{
			title: "Terminal",
			icon: SquareTerminal,
			onPress: () =>
				router.push({
					pathname: "/terminal",
					params: { projectId, chatId: sessionId },
				}),
		},
	];
	// The computer keeps its files and terminal: named here, opened there.
	if (computer)
		return showMenu({
			title: `Open these in ytimesy on ${computer.device.name}`,
			items: views.map((view) => ({ ...view, disabled: true })),
		});
	showMenu({
		items: [
			...views,
			{ title: "Open on the web", icon: Globe, onPress: () => openLink(url) },
			{
				title: "Share link",
				icon: ShareIcon,
				onPress: () => void Share.share({ message: url }),
			},
			...(listed && listed.role !== "y2"
				? [
						{
							title: "Archive",
							icon: Archive,
							danger: true,
							onPress: () => void archiveChat(listed),
						},
					]
				: []),
		],
	});
}

function Transcript({
	chat,
	state,
	since,
}: {
	chat: ChatHandle;
	state: ChatState;
	/** When the running turn began. */
	since: string | null;
}) {
	const list = useRef<FlashListRef<TimelineRow>>(null);
	const [away, setAway] = useState(false);
	// The chat stays at its end (new text, the keyboard, a taller composer)
	// until the reader scrolls away, and again once they return or send.
	const atEnd = useRef(true);
	// Shown once it is at its end: a long chat never opens elsewhere and jumps.
	const [drawn, setDrawn] = useState(false);
	const [firstRow] = useState(Math.max(0, state.rows.length - FIRST_ROWS));
	const byHand = useRef(false);
	const toEnd = (animated = false) => {
		atEnd.current = true;
		list.current?.scrollToEnd({ animated });
	};
	const keepEnd = () => {
		if (atEnd.current) toEnd();
	};
	const { sending } = state;
	// biome-ignore lint/correctness/useExhaustiveDependencies: once per message sent
	useEffect(() => {
		if (sending) toEnd(true);
	}, [sending]);
	const { rows, loading, loadingOlder } = state;
	const error = state.refused ?? state.error;
	const last = rows.at(-1);

	const onScroll = ({
		nativeEvent: { contentOffset, contentSize, layoutMeasurement },
	}: NativeSyntheticEvent<NativeScrollEvent>) => {
		const left =
			contentSize.height - contentOffset.y - layoutMeasurement.height;
		if (byHand.current) atEnd.current = left < NEAR_END;
		setAway(left > NEAR_END * 3 && !atEnd.current);
	};

	if (loading) return <Loading />;
	if (!rows.length)
		return error ? (
			<View style={[styles.alone, column]}>
				<ErrorNote message={error} />
			</View>
		) : state.onComputer ? (
			<Empty
				detail="Its messages stay there. Open it in the desktop app."
				title="This thread is on your computer"
			/>
		) : (
			<Empty icon={<YMark size={36} />} title="What should we build?" />
		);
	return (
		<View style={styles.screen}>
			<FlashList
				contentContainerStyle={styles.list}
				data={rows}
				extraData={last?.id}
				getItemType={(row) => (row.kind === "work" ? "work" : row.item.kind)}
				keyboardDismissMode="interactive"
				keyboardShouldPersistTaps="handled"
				keyExtractor={(row) => row.id}
				ListFooterComponent={<Footer since={since} state={state} />}
				ListHeaderComponent={
					loadingOlder ? (
						<ActivityIndicator color={color.muted} style={styles.older} />
					) : null
				}
				initialScrollIndex={firstRow}
				onLoad={() => {
					keepEnd();
					requestAnimationFrame(() => setDrawn(true));
				}}
				onContentSizeChange={keepEnd}
				onLayout={keepEnd}
				onMomentumScrollEnd={() => {
					byHand.current = false;
				}}
				onScroll={onScroll}
				onScrollBeginDrag={() => {
					byHand.current = true;
				}}
				onStartReached={chat.loadOlder}
				onStartReachedThreshold={0.5}
				overrideProps={{ initialDrawBatchSize: FIRST_ROWS }}
				ref={list}
				style={drawn ? null : styles.hidden}
				renderItem={({ item }) => (
					<View style={column}>
						<TimelineRowView
							chat={chat}
							isLast={item.id === last?.id}
							row={item}
						/>
					</View>
				)}
				testID="transcript"
			/>
			{away ? (
				<Animated.View
					entering={FadeIn.duration(150)}
					exiting={FadeOut.duration(150)}
					style={styles.down}
				>
					<Press
						accessibilityLabel="Go to the latest message"
						onPress={() => toEnd(true)}
						style={styles.downButton}
					>
						<Icon of={ArrowDown} size={18} tint={color.text} />
					</Press>
				</Animated.View>
			) : null}
		</View>
	);
}

/** What the turn is doing, when no row already says so; then any failure. */
function Footer({ state, since }: { state: ChatState; since: string | null }) {
	const step = liveStepOf(state.items);
	const last = childTaskPublicItems(state.items).findLast(
		(item) =>
			(item.kind !== "userMessage" || !item.queued) &&
			!(item.kind === "reasoning" && item.step),
	);
	const says =
		last &&
		(isStepRunning(last) ||
			(last.kind === "agentMessage" && last.streaming === true));
	const busy = (state.turnStatus === "running" || state.sending) && !says;
	const helpers =
		!says && !state.sending && state.turnStatus !== "running" && since !== null;
	const failure = state.refused ?? state.error;
	return (
		<View style={[styles.footer, column]}>
			{busy ? (
				<View style={styles.working} testID="working-line">
					<Spinner size={13} />
					<Txt size="label" tone="secondary">
						{/* No clock: the time beside it is the turn's. */}
						{step ? liveStepLabel(step, null) : startingTurnLabel(state.phase)}
					</Txt>
					{since ? <Elapsed since={since} /> : null}
				</View>
			) : null}
			{helpers ? (
				<View style={styles.working} testID="waiting-for-helpers">
					<Spinner size={13} />
					<Txt size="label" tone="secondary">
						Waiting for helpers
					</Txt>
					<Elapsed since={since} />
				</View>
			) : null}
			{failure ? <ErrorNote message={failure} /> : null}
		</View>
	);
}

function Elapsed({ since }: { since: string }) {
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const tick = setInterval(() => setNow(Date.now()), 1_000);
		return () => clearInterval(tick);
	}, []);
	return (
		<Txt size="small" style={styles.elapsed} tone="muted">
			{elapsed(since, now)}
		</Txt>
	);
}

const styles = StyleSheet.create({
	screen: { backgroundColor: color.background, flex: 1 },
	alone: { flex: 1, justifyContent: "center", padding: space.lg },
	title: { alignItems: "center", maxWidth: 250 },
	titleLine: { alignItems: "center", flexDirection: "row", gap: 6 },
	shrink: { flexShrink: 1 },
	list: { paddingBottom: space.sm, paddingTop: space.sm },
	older: { padding: space.md },
	footer: { gap: space.sm, paddingHorizontal: space.lg, paddingVertical: 6 },
	working: {
		alignItems: "center",
		flexDirection: "row",
		gap: space.sm + 2,
		minHeight: 30,
	},
	hidden: { opacity: 0 },
	elapsed: { fontVariant: ["tabular-nums"] },
	down: { bottom: space.md, position: "absolute", right: space.lg },
	downButton: {
		alignItems: "center",
		backgroundColor: color.raised,
		borderColor: color.line,
		borderRadius: 20,
		borderWidth: 1,
		height: 40,
		justifyContent: "center",
		width: 40,
	},
});
