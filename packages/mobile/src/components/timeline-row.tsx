import * as Clipboard from "expo-clipboard";
import { router } from "expo-router";
import {
	ArrowUp,
	ArrowUpRight,
	Check,
	ChevronDown,
	ChevronRight,
	Circle,
	CircleAlert,
	CircleDot,
	Copy,
	FileText,
	GitPullRequest,
	Globe,
	Image as ImageIcon,
	Lightbulb,
	type LucideIcon,
	Pencil,
	Terminal,
	Trash2,
	Wrench,
} from "lucide-react-native";
import { memo, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { pendingPlanId } from "#/domain/agent-plan";
import { chatEvent } from "#/domain/chat-event";
import { pushApprovalOutcome } from "#/domain/push-approval";
import {
	requestedSecrets,
	secretRequestOutcome,
} from "#/domain/secret-request";
import type {
	MessageSender,
	NoticeSessionItem,
	SessionItem,
	UserMessageItem,
} from "#/domain/session-item";
import { userQuestionReply } from "#/domain/user-question";
import { chatWebUrl } from "@/lib/links";
import { openSheet } from "@/lib/open-sheet";
import { color, radius, space } from "@/lib/theme";
import {
	isStepRunning,
	type StepIcon,
	stepLabel,
	type TimelineRow,
	workSummary,
} from "@/lib/timeline";
import { useApp } from "@/stores/app";
import type { ChatHandle } from "@/stores/chat";
import { PushCard, QuestionCard, SecretsCard } from "./asks";
import { Spinner } from "./brand";
import { Counts } from "./diff";
import { Markdown, openLink } from "./markdown";
import { showMenu } from "./menu";
import { Button, Card, ErrorNote, Icon, Press, Txt } from "./ui";

export const TimelineRowView = memo(function TimelineRowView({
	row,
	chat,
	isLast,
}: {
	row: TimelineRow;
	chat: ChatHandle;
	isLast: boolean;
}) {
	return (
		<View style={styles.row}>
			{row.kind === "work" ? (
				<Work chat={chat} items={row.items} />
			) : (
				<Item chat={chat} isLast={isLast} item={row.item} />
			)}
		</View>
	);
});

function Item({
	item,
	chat,
	isLast,
}: {
	item: SessionItem;
	chat: ChatHandle;
	isLast: boolean;
}) {
	const { projectId, sessionId, items } = chat.store.getState();
	switch (item.kind) {
		case "userMessage": {
			// Nobody typed it: a command ended, a wake fired.
			const event = chatEvent(item);
			if (event) return <Line text={event.title} />;
			return <UserMessage chat={chat} item={item} />;
		}
		case "agentMessage":
			return (
				<View testID="agent-message">
					<Markdown text={item.text} />
				</View>
			);
		case "plan":
			return item.todos?.length ? (
				<Todos todos={item.todos} />
			) : (
				<Markdown text={item.text} />
			);
		case "planProposal":
			return (
				<Card testID="plan-card">
					<Txt size="tiny" tone="muted" weight="600">
						Plan
					</Txt>
					<Markdown text={item.text} />
					{pendingPlanId(items) === item.id ? (
						<Button
							onPress={() =>
								chat.send("Approved. Go ahead with the plan.", {
									approvesPlan: true,
								})
							}
							title="Approve plan"
						/>
					) : null}
				</Card>
			);
		case "userQuestion":
			return (
				<QuestionCard
					answer={chat.send}
					reply={userQuestionReply(items, item.id)}
					questions={item.questions}
				/>
			);
		case "secretRequest": {
			const outcome = secretRequestOutcome(items, item.id);
			const names = requestedSecrets(item)
				.map(({ name }) => name)
				.join(", ");
			if (outcome === "pending" && chat.place())
				return <Line text={`Add ${names} in ytimesy on your computer.`} />;
			return outcome === "pending" ? (
				<SecretsCard
					answer={chat.send}
					projectId={projectId}
					secrets={requestedSecrets(item)}
				/>
			) : (
				<Line
					icon={Check}
					text={
						outcome === "provided"
							? `Secrets saved: ${names}`
							: `Asked for ${names}`
					}
				/>
			);
		}
		case "pushApproval":
			if (chat.place())
				return pushApprovalOutcome(items, item.id).answer === "pending" ? (
					<Line text="Waiting to push. Answer in ytimesy on your computer." />
				) : null;
			return sessionId ? (
				<PushCardFor chat={chat} item={item} sessionId={sessionId} />
			) : null;
		case "modelSwitch":
			return (
				<View style={styles.stack}>
					<Line text={item.message} />
					{item.state === "awaitingApproval" && isLast ? (
						<Button
							kind="quiet"
							onPress={() => chat.send("Continue", { continueOn: item.to.key })}
							title={`Continue on ${item.to.model}`}
						/>
					) : null}
				</View>
			);
		case "error":
			return (
				<View style={styles.stack}>
					<ErrorNote message={item.message} />
					{isLast ? (
						<Button
							kind="quiet"
							onPress={() => chat.send("Continue")}
							testID="continue-failed"
							title="Continue"
						/>
					) : null}
				</View>
			);
		case "notice":
			if (item.event) return <Line text={item.event.title} />;
			return <Notice item={item} projectId={projectId} />;
		case "memorySave":
			return (
				<Line
					icon={Lightbulb}
					text={`Saved to memory: ${item.lines.length} ${item.lines.length === 1 ? "note" : "notes"}`}
				/>
			);
		case "handoff":
			return <Line text={`Continued from “${item.title}”`} />;
		case "canvas":
			if (chat.place())
				return <Line text={`${item.title}: open it on your computer.`} />;
			return (
				<OnWeb
					detail="Open on the web"
					onPress={() =>
						sessionId && openLink(chatWebUrl(projectId, sessionId))
					}
					title={item.title}
				/>
			);
		case "computerUseRequest":
			return (
				<Line text="Needs computer use. Turn it on in the desktop app to continue." />
			);
		default:
			return null;
	}
}

function PushCardFor({
	chat,
	item,
	sessionId,
}: {
	chat: ChatHandle;
	item: Extract<SessionItem, { kind: "pushApproval" }>;
	sessionId: string;
}) {
	const { items } = chat.store.getState();
	const settled = useMemo(
		() => pushApprovalOutcome(items, item.id),
		[items, item.id],
	);
	return (
		<PushCard
			itemId={item.id}
			request={item}
			sessionId={sessionId}
			settled={settled}
		/>
	);
}

/** Who wrote a message the person did not. */
const SENDERS: Partial<Record<MessageSender, string>> = {
	"super-agent": "Super agent",
	helper: "Helper",
	lead: "Main",
	wake: "ytimesy",
	app: "ytimesy",
};

/** Small words, a full-size target; the two never overlap. */
const QUEUE_SLOP = { top: 12, bottom: 12, left: 8, right: 8 };

function UserMessage({
	item,
	chat,
}: {
	item: UserMessageItem;
	chat: ChatHandle;
}) {
	const sender = item.sentBy ? SENDERS[item.sentBy] : undefined;
	const waiting = item.queued === true && item.released !== true;
	const canSendNow = waiting && !item.heldForSetup;
	// Its files would be lost on the way back to the composer.
	const canEdit = waiting && !item.attachments?.length;
	const sendNow = () => void chat.sendQueuedNow(item.id);
	const edit = () => void chat.editQueued(item.id, item.text);
	const menu = () =>
		showMenu({
			items: [
				...(canSendNow
					? [
							{
								title: "Send now",
								icon: ArrowUp,
								onPress: sendNow,
							},
						]
					: []),
				{
					title: "Copy",
					icon: Copy,
					onPress: () => void Clipboard.setStringAsync(item.text),
				},
				...(canEdit
					? [
							{
								title: "Edit",
								icon: Pencil,
								onPress: edit,
							},
						]
					: []),
				...(waiting
					? [
							{
								title: "Remove",
								icon: Trash2,
								danger: true,
								onPress: () => void chat.removeQueued(item.id),
							},
						]
					: []),
			],
		});
	return (
		<View style={[styles.user, sender ? styles.fromOther : null]}>
			{sender ? (
				<Txt size="tiny" tone="muted">
					{sender}
				</Txt>
			) : null}
			<Press
				accessibilityHint="Long press for actions"
				accessibilityLabel={item.text}
				accessibilityRole="text"
				onLongPress={menu}
				onPress={waiting ? menu : undefined}
				sink={0.99}
				style={[
					styles.bubble,
					sender ? styles.otherBubble : null,
					waiting || item.sending ? styles.waiting : null,
				]}
				testID="user-message"
			>
				{item.attachments?.map((file) => (
					<View key={file.id} style={styles.file}>
						<Icon
							of={file.mediaType.startsWith("image/") ? ImageIcon : FileText}
							size={15}
						/>
						<Txt numberOfLines={1} size="small" tone="secondary">
							{file.name}
						</Txt>
					</View>
				))}
				{item.text ? <Txt>{item.text}</Txt> : null}
			</Press>
			{item.queued ? (
				<View style={styles.queue}>
					<Txt size="small" tone="muted">
						{item.heldForSetup
							? "Waits for project setup"
							: item.released
								? "Sending now"
								: "Queued"}
					</Txt>
					{canEdit ? (
						<Press hitSlop={QUEUE_SLOP} onPress={edit} testID="edit-queued">
							<Txt size="small" tone="secondary" weight="600">
								Edit
							</Txt>
						</Press>
					) : null}
					{canSendNow ? (
						<Press
							hitSlop={QUEUE_SLOP}
							onPress={sendNow}
							testID="send-queued-now"
						>
							<Txt size="small" tone="strong" weight="600">
								Send now
							</Txt>
						</Press>
					) : null}
				</View>
			) : null}
		</View>
	);
}

function Todos({
	todos,
}: {
	todos: readonly { readonly text: string; readonly status: string }[];
}) {
	const done = todos.filter(({ status }) => status === "completed").length;
	return (
		<Card>
			<Txt size="tiny" tone="muted" weight="600">
				{done} of {todos.length} done
			</Txt>
			{todos.map((todo) => {
				const finished = todo.status === "completed";
				const active = todo.status === "in_progress";
				return (
					<View key={todo.text} style={styles.todo}>
						<View style={styles.todoMark}>
							<Icon
								of={finished ? Check : active ? CircleDot : Circle}
								size={16}
								tint={
									active ? color.strong : finished ? color.success : color.faint
								}
							/>
						</View>
						<Txt
							size="label"
							style={styles.grow}
							tone={finished ? "muted" : active ? "strong" : "secondary"}
							weight={active ? "500" : undefined}
						>
							{todo.text}
						</Txt>
					</View>
				);
			})}
		</Card>
	);
}

function Notice({
	item,
	projectId,
}: {
	item: NoticeSessionItem;
	projectId: string;
}) {
	const pull = item.pullRequest;
	if (pull?.state === "opened")
		return (
			<OnWeb
				detail={pull.draft ? "Draft pull request" : "Pull request"}
				icon={GitPullRequest}
				onPress={() => openPull(projectId, pull)}
				title={`#${pull.number}`}
				tint={pull.draft ? color.muted : color.success}
			/>
		);
	if (pull) return <Line busy text="Opening a pull request" />;
	return (
		<Line
			busy={item.startingMachine || item.savingChanges}
			text={item.message || "Stopped"}
		/>
	);
}

/** In the app when it is the project's own repository, else on GitHub. */
function openPull(projectId: string, pull: { number: number; url: string }) {
	const project = useApp.getState().projects.find(({ id }) => id === projectId);
	if (project && pull.url.includes(`/${project.fullName}/pull/`))
		router.push({
			pathname: "/pull/[number]",
			params: { number: String(pull.number), projectId },
		});
	else openLink(pull.url);
}

/** A quiet line about the turn. */
function Line({
	text,
	icon,
	busy,
}: {
	text: string;
	icon?: LucideIcon;
	busy?: boolean;
}) {
	return (
		<View style={styles.line}>
			{busy ? <Spinner size={12} /> : null}
			{!busy && icon ? <Icon of={icon} size={15} tint={color.muted} /> : null}
			<Txt size="small" style={styles.grow} tone="muted">
				{text}
			</Txt>
		</View>
	);
}

function OnWeb({
	title,
	detail,
	icon = Globe,
	tint = color.secondary,
	onPress,
}: {
	title: string;
	detail: string;
	icon?: LucideIcon;
	tint?: string;
	onPress: () => void;
}) {
	return (
		<Press
			accessibilityLabel={`${detail} ${title}`}
			onPress={onPress}
			style={styles.link}
		>
			<Icon of={icon} tint={tint} />
			<View style={styles.grow}>
				<Txt numberOfLines={1} size="label" weight="500">
					{title}
				</Txt>
				<Txt size="small" tone="muted">
					{detail}
				</Txt>
			</View>
			<Icon of={ArrowUpRight} size={16} tint={color.muted} />
		</Press>
	);
}

const STEP_ICONS: Record<StepIcon, LucideIcon> = {
	thought: Lightbulb,
	command: Terminal,
	edit: Pencil,
	search: Globe,
	tool: Wrench,
};

/** A run of tool steps: one line, and each step when opened. */
function Work({
	items,
	chat,
}: {
	items: readonly SessionItem[];
	chat: ChatHandle;
}) {
	const [open, setOpen] = useState(false);
	const [only] = items;
	if (items.length === 1 && only) return <Step chat={chat} item={only} />;
	const running = items.findLast(isStepRunning);
	const line = running ? stepLabel(running) : workSummary(items);
	return (
		<View>
			<Press
				accessibilityLabel={line.title}
				accessibilityState={{ expanded: open }}
				onPress={() => setOpen(!open)}
				sink={0.995}
				style={styles.step}
				testID="work-group"
			>
				{running ? (
					<Spinner size={13} />
				) : (
					<Icon of={STEP_ICONS[line.icon]} size={15} tint={color.muted} />
				)}
				<Txt
					ellipsizeMode="middle"
					numberOfLines={1}
					size="label"
					style={styles.shrink}
					tone="secondary"
				>
					{line.title}
				</Txt>
				<Icon
					of={open ? ChevronDown : ChevronRight}
					size={14}
					tint={color.faint}
				/>
			</Press>
			{open ? (
				<View style={styles.steps}>
					{items.map((item) => (
						<Step chat={chat} item={item} key={item.id} />
					))}
				</View>
			) : null}
		</View>
	);
}

function Step({ item, chat }: { item: SessionItem; chat: ChatHandle }) {
	const label = stepLabel(item);
	const { projectId, sessionId } = chat.store.getState();
	return (
		<Press
			accessibilityLabel={label.title}
			disabled={!label.opens}
			quietlyDisabled
			onPress={() =>
				openSheet({
					pathname: "/step",
					params: { projectId, chatId: sessionId ?? "", itemId: item.id },
				})
			}
			sink={0.995}
			style={styles.step}
			testID="step"
		>
			{isStepRunning(item) ? (
				<Spinner size={13} />
			) : (
				<Icon
					of={label.failed ? CircleAlert : STEP_ICONS[label.icon]}
					size={15}
					tint={label.failed ? color.failure : color.muted}
				/>
			)}
			<Txt
				ellipsizeMode="middle"
				numberOfLines={1}
				size="label"
				style={styles.shrink}
				tone="secondary"
			>
				{label.title}
			</Txt>
			{label.additions !== undefined ? (
				<Counts additions={label.additions} deletions={label.deletions ?? 0} />
			) : null}
		</Press>
	);
}

const styles = StyleSheet.create({
	row: { paddingHorizontal: space.lg, paddingVertical: 6 },
	stack: { gap: space.sm },
	grow: { flex: 1 },
	shrink: { flexShrink: 1 },
	user: {
		alignItems: "flex-end",
		gap: space.xs,
		paddingLeft: 44,
		paddingTop: 10,
	},
	fromOther: { alignItems: "flex-start", paddingLeft: 0, paddingRight: 44 },
	bubble: {
		backgroundColor: color.bubble,
		borderCurve: "continuous",
		borderRadius: radius.bubble,
		gap: 6,
		paddingHorizontal: 15,
		paddingVertical: 10,
	},
	otherBubble: { backgroundColor: color.surface },
	waiting: { opacity: 0.6 },
	queue: {
		alignItems: "center",
		flexDirection: "row",
		gap: space.lg,
		paddingVertical: space.xs,
	},
	file: { alignItems: "center", flexDirection: "row", gap: 6 },
	todo: { flexDirection: "row", gap: space.sm + 2 },
	todoMark: { paddingTop: 2 },
	line: { alignItems: "center", flexDirection: "row", gap: space.sm },
	link: {
		alignItems: "center",
		backgroundColor: color.surface,
		borderColor: color.line,
		borderCurve: "continuous",
		borderRadius: radius.lg,
		borderWidth: 1,
		flexDirection: "row",
		gap: space.md,
		minHeight: 60,
		paddingHorizontal: space.lg,
	},
	step: {
		alignItems: "center",
		flexDirection: "row",
		gap: space.sm,
		minHeight: 34,
	},
	steps: {
		borderLeftColor: color.line,
		borderLeftWidth: 1,
		marginLeft: 7,
		paddingLeft: space.md,
	},
});
