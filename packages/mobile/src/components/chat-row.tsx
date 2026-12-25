import * as Clipboard from "expo-clipboard";
import { router } from "expo-router";
import {
	Archive,
	CircleAlert,
	Cloud,
	GitMerge,
	GitPullRequest,
	Laptop,
	Link,
	Reply,
} from "lucide-react-native";
import { memo } from "react";
import { Alert, StyleSheet, View } from "react-native";
import Swipeable from "react-native-gesture-handler/ReanimatedSwipeable";
import {
	chatWaitingOnLabel,
	compactRelativeAge,
	projectColor,
} from "#/domain/sidebar-chats";
import type { ListedPullRequest } from "#/domain/sidebar-pr";
import { sidebarChatPrMarkForWorkspace } from "#/domain/sidebar-pr";
import { threadColor } from "#/domain/thread-color";
import { threadLabel } from "#/domain/thread-label";
import { errorMessage } from "@/lib/api";
import {
	type Chat,
	crewSummary,
	isRunning,
	isUnread,
	type Project,
	projectName,
	sectionOf,
} from "@/lib/chats";
import { haptic } from "@/lib/haptics";
import { chatWebUrl } from "@/lib/links";
import { color, radius, space } from "@/lib/theme";
import { archive, useApp } from "@/stores/app";
import { Spinner, YMark } from "./brand";
import { showMenu } from "./menu";
import { Icon, Press, Txt } from "./ui";

export const openChat = (chat: Chat) =>
	router.push({
		pathname: "/chat/[id]",
		params: { id: chat.id, projectId: chat.projectId },
	});

export async function archiveChat(chat: Chat) {
	haptic("tap");
	await archive(chat).catch((error) =>
		Alert.alert("Not archived", errorMessage(error)),
	);
}

/** A question or a secret can be answered without opening the thread. */
export const canAnswerHere = (chat: Chat) =>
	chat.waitingOn === "question" || chat.waitingOn === "secret";

export const openAsk = (chat: Chat) =>
	router.push({
		pathname: "/ask",
		params: { chatId: chat.id, projectId: chat.projectId },
	});

function rowMenu(chat: Chat) {
	haptic("select");
	showMenu({
		title: chat.title,
		items: [
			...(canAnswerHere(chat)
				? [{ title: "Answer", icon: Reply, onPress: () => openAsk(chat) }]
				: []),
			{
				title: "Copy link",
				icon: Link,
				onPress: () =>
					void Clipboard.setStringAsync(chatWebUrl(chat.projectId, chat.id)),
			},
			...(chat.role === "y2"
				? []
				: [
						{
							title: "Archive",
							icon: Archive,
							danger: true,
							onPress: () => void archiveChat(chat),
						},
					]),
		],
	});
}

export const ChatRow = memo(function ChatRow({
	chat,
	project,
	pulls,
}: {
	chat: Chat;
	project: Project | undefined;
	pulls: readonly ListedPullRequest[] | undefined;
}) {
	const unread = useApp((state) => isUnread(chat, state.seen));
	const waiting = sectionOf(chat) === "needs-you" ? chat.waitingOn : null;
	const running = isRunning(chat);
	const tint = threadColor(chat);
	const pull = sidebarChatPrMarkForWorkspace({
		workspaceId: chat.workspaceId,
		workingBranch: chat.workingBranch,
		pullRequests: pulls ?? [],
	})?.pr;
	const row = (
		<Press
			accessibilityHint="Long press for actions"
			onLongPress={() => rowMenu(chat)}
			onPress={() => openChat(chat)}
			sink={0.985}
			style={styles.row}
			testID={`thread-${chat.id}`}
		>
			<View style={styles.mark}>
				{running ? (
					<Spinner size={17} tint={tint} />
				) : (
					<YMark size={20} tint={tint} />
				)}
			</View>
			<View style={styles.body}>
				<Txt
					numberOfLines={1}
					size="row"
					tone={unread || waiting ? "strong" : "text"}
					weight={unread || waiting ? "600" : undefined}
				>
					{chat.title}
				</Txt>
				<View style={styles.meta}>
					<View
						style={[
							styles.dot,
							{ backgroundColor: projectColor(chat.projectId) },
						]}
					/>
					<Txt
						numberOfLines={1}
						size="small"
						style={styles.shrink}
						tone="muted"
					>
						{waiting
							? chatWaitingOnLabel(waiting)
							: threadLabel(projectName(project), chat)}
					</Txt>
					{chat.executionPlace === "device" ? (
						<Icon of={Laptop} size={12} tint={color.muted} />
					) : chat.workspaceId ? (
						<Icon of={Cloud} size={12} tint={color.muted} />
					) : null}
					{pull ? <PullMark pull={pull} /> : null}
				</View>
			</View>
			<View style={styles.side}>
				{waiting === "failed" ? (
					<Icon of={CircleAlert} size={17} tint={color.failure} />
				) : canAnswerHere(chat) ? (
					<Press
						accessibilityLabel={`Answer ${chat.title}`}
						hitSlop={8}
						onPress={() => openAsk(chat)}
						style={styles.answer}
						testID={`answer-${chat.id}`}
					>
						<Txt size="small" tone="onPrimary" weight="600">
							Answer
						</Txt>
					</Press>
				) : waiting || unread ? (
					<View
						accessibilityLabel={waiting ? "Needs you" : "New reply"}
						accessible
						style={[styles.badge, waiting ? styles.attention : null]}
					/>
				) : (
					<Txt size="small" style={styles.age} tone="muted">
						{compactRelativeAge(chat.updatedAt)}
					</Txt>
				)}
			</View>
		</Press>
	);
	return (
		<Swipeable
			friction={1.6}
			onSwipeableWillOpen={() => void archiveChat(chat)}
			overshootFriction={8}
			renderRightActions={() => (
				<View style={styles.archive}>
					<Icon of={Archive} size={20} tint={color.text} />
				</View>
			)}
			rightThreshold={110}
		>
			<View style={styles.cover}>{row}</View>
		</Swipeable>
	);
});

function PullMark({
	pull,
}: {
	pull: NonNullable<ReturnType<typeof sidebarChatPrMarkForWorkspace>>["pr"];
}) {
	const tint = {
		open: color.success,
		merged: color.merged,
		draft: color.muted,
		closed: color.muted,
	}[pull.state];
	const failing = pull.checks === "failed";
	return (
		<View
			accessibilityLabel={`Pull request ${pull.number}${failing ? ", checks failed" : ""}`}
			accessible
			style={styles.pull}
		>
			<Icon
				of={pull.state === "merged" ? GitMerge : GitPullRequest}
				size={12}
				tint={failing ? color.failure : tint}
			/>
			<Txt size="small" style={{ color: failing ? color.failure : tint }}>
				#{pull.number}
			</Txt>
		</View>
	);
}

/** A project's Super agent: the project, and what its threads are doing. */
export const SuperAgentRow = memo(function SuperAgentRow({
	chat,
	project,
	threads,
}: {
	chat: Chat;
	project: Project | undefined;
	threads: readonly Chat[];
}) {
	const waiting = threads.some((thread) => sectionOf(thread) === "needs-you");
	return (
		<Press
			onLongPress={() => rowMenu(chat)}
			onPress={() => openChat(chat)}
			sink={0.98}
			style={styles.agent}
			testID={`super-agent-${chat.projectId}`}
		>
			<View style={styles.agentMark}>
				{isRunning(chat) ? <Spinner size={18} /> : <YMark size={22} />}
			</View>
			<View style={styles.body}>
				<Txt numberOfLines={1} size="row" tone="strong" weight="600">
					{projectName(project)}
				</Txt>
				<Txt numberOfLines={1} size="small" tone="muted">
					Super agent · {crewSummary(threads)}
				</Txt>
			</View>
			{waiting ? <View style={[styles.badge, styles.attention]} /> : null}
		</Press>
	);
});

const styles = StyleSheet.create({
	// Stays solid while a held row dims, so the action behind never shows through.
	cover: { backgroundColor: color.background },
	row: {
		alignItems: "center",
		flexDirection: "row",
		gap: space.md,
		minHeight: 62,
		paddingHorizontal: space.lg,
		paddingVertical: space.sm,
	},
	mark: { alignItems: "center", width: 24 },
	body: { flex: 1, gap: 3 },
	shrink: { flexShrink: 1 },
	meta: { alignItems: "center", flexDirection: "row", gap: 6 },
	dot: { borderRadius: 3, height: 6, width: 6 },
	side: { alignItems: "flex-end", minWidth: 28 },
	age: { fontVariant: ["tabular-nums"] },
	badge: {
		backgroundColor: color.primary,
		borderRadius: 4,
		height: 8,
		width: 8,
	},
	attention: { backgroundColor: color.attention },
	answer: {
		backgroundColor: color.primary,
		borderRadius: 15,
		justifyContent: "center",
		minHeight: 30,
		paddingHorizontal: space.md,
	},
	archive: {
		alignItems: "center",
		backgroundColor: color.raised,
		justifyContent: "center",
		width: 84,
	},
	pull: { alignItems: "center", flexDirection: "row", gap: 3 },
	agent: {
		alignItems: "center",
		backgroundColor: color.surface,
		borderColor: color.line,
		borderCurve: "continuous",
		borderRadius: radius.lg,
		borderWidth: 1,
		flexDirection: "row",
		gap: space.md,
		marginHorizontal: space.lg,
		marginTop: space.lg,
		minHeight: 66,
		paddingHorizontal: space.md,
	},
	agentMark: { alignItems: "center", width: 28 },
});
