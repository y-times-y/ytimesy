import type { AgentProviderId } from "./agent-provider";
import { startsTurn } from "./child-task-activity";
import { isSetupChatTitle } from "./environment-setup";
import { parseLocalRouteId } from "./local-route";
import type { MachineSizeId } from "./machine-size";
import { pushApprovalOutcome } from "./push-approval";
import {
	isTurnRunning,
	type SessionItem,
	type SessionTurnStatus,
	sessionTitleFromText,
	UNTITLED_SESSION_TITLE,
} from "./session-item";
import type { SidebarPullRequest } from "./sidebar-chat-status";

export type SidebarChat = {
	readonly id: string;
	readonly title: string;
	readonly turnStatus?: SessionTurnStatus;
	readonly listedModelId?: string | null;
	readonly harnessId?: AgentProviderId | null;
	readonly updatedAt?: string | null;
	/** When the chat was created (the Created thread sort); absent where unknown. */
	readonly createdAt?: string | null;
	readonly workspaceId?: string | null;
	readonly workingBranch?: string | null;
	/** The branch the composer shows (the open chat's selectedBranch), for first paint. */
	readonly selectedBranch?: string | null;
	/** The chat's pull request, when the project's PR list has one for its branch. */
	readonly pr?: SidebarPullRequest | null;
	/** What the chat waits on from the user, if anything (chatWaitingOn). */
	readonly waitingOn?: ChatWaitingOn | null;
	/** When Main's or a helper's active turn started, if one runs. */
	readonly workingSince?: string | null;
	/** When this stretch of work began, across its wake-ups (work-stretch.ts); absent: only workingSince is known. */
	readonly workedSince?: string | null;
	/** The thread's own machine size; absent when it takes the project's. */
	readonly machineSize?: MachineSizeId | null;
	/** Opened but nothing sent: "New chat" reuses it; listed only while open. */
	readonly unused?: boolean;
	/** A message waits in it for the project's environment (setup running or failed). */
	readonly waitsForSetup?: boolean;
	/**
	 * Created or queued with a message and no turn has settled yet, and recent:
	 * its turn is about to run (a machine starting, a queued turn). It lists as
	 * Working from the first paint, never as Recently finished.
	 */
	readonly starting?: boolean;
	/** One of the project's Y² chats (src/domain/y-squared.ts): always listed first. */
	readonly role?: "y2";
	/** The stored role of a Y² chat, before the list marks the listed ones (`role`). */
	readonly chatRole?: "y2";
	/** The computer the chat runs on (a computer chat or a computer's Y²), and its name. */
	readonly deviceId?: string | null;
	readonly computerName?: string | null;
	/** Where the server says the chat runs; absent on a row this computer made. */
	readonly executionPlace?: "cloud" | "device" | null;
	/** The thread's number in its project: with the project's name, its readable name (src/domain/thread-label.ts). */
	readonly threadNumber?: number | null;
	/** The chat lives only on this computer's store: the server holds no record of it (src/domain/local-thread-list.ts). */
	readonly localOnly?: true;
	/** Where a chat began when a coding agent's session was brought in as it ("Claude Code"): a tooltip tag. */
	readonly sourceLabel?: string;
	/** A chat whose history is still being read from its original, or could not be read. */
	readonly history?: "pending" | "missing";
};

/**
 * The chats the sidebar shows: an opened chat nothing was sent to (a new
 * chat the user left, e.g. for an import's chat) is listed only while it
 * is the open one. "New chat" reuses it, so it is never lost.
 */
export function visibleSidebarChats<Chat extends SidebarChat>(
	chats: readonly Chat[],
	openChatId: string | undefined,
): Chat[] {
	// A chat holding a message for setup is in use, whatever else it says.
	return chats.filter(
		(chat) => !chat.unused || chat.waitsForSetup || chat.id === openChatId,
	);
}

export const CHAT_SEEN_STORAGE_KEY = "ytimesy-chat-seen";
/** When this browser started tracking seen chats: older replies count as read. */
export const CHAT_SEEN_SINCE_STORAGE_KEY = "ytimesy-chat-seen-since";
/** Seen keys kept in storage; older ones fall off. */
const CHAT_SEEN_KEYS_KEPT = 500;

export function parseSeenSince(raw: string | null): number | null {
	const value = raw ? Number(raw) : Number.NaN;
	return Number.isFinite(value) && value > 0 ? value : null;
}

export function compactRelativeAge(
	from: string | null | undefined,
	nowMs = Date.now(),
) {
	if (!from) return null;
	const then = Date.parse(from);
	if (!Number.isFinite(then)) return null;
	const seconds = Math.max(0, Math.floor((nowMs - then) / 1000));
	if (seconds < 45) return "now";
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}h`;
	const days = Math.floor(hours / 24);
	if (days < 7) return `${days}d`;
	const weeks = Math.floor(days / 7);
	if (weeks < 5) return `${weeks}w`;
	return `${Math.floor(days / 30)}mo`;
}

export function sidebarChatSeenKey(input: {
	readonly id: string;
	readonly turnStatus?: SessionTurnStatus;
	readonly updatedAt?: string | null;
}) {
	return `${input.id}:${input.turnStatus ?? "idle"}:${input.updatedAt ?? ""}`;
}

export function parseSeenChatKeys(raw: string | null): readonly string[] {
	if (!raw) return [];
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return parsed.filter((key): key is string => typeof key === "string");
	} catch {
		return [];
	}
}

export function seenChatStorageValue(keys: readonly string[]) {
	return JSON.stringify([...new Set(keys)]);
}

/** Seen chat keys to store: unique, newest last, the oldest dropped past a cap. */
export function trimmedSeenChatKeys(keys: readonly string[]): string[] {
	return [...new Set(keys)].slice(-CHAT_SEEN_KEYS_KEPT);
}

export function sidebarChatsEmptyCopy(input: {
	loading: boolean;
	projectSelected: boolean;
}): string | null {
	if (input.loading) return "Loading chats…";
	if (!input.projectSelected) return "Pick a repository to start a chat.";
	return "No chats yet.";
}

export function newChatIsActive(input: {
	projectSelected: boolean;
	hasUserMessage: boolean;
}): boolean {
	return input.projectSelected && !input.hasUserMessage;
}

export const SIDEBAR_PINNED_STORAGE_KEY = "ytimesy-sidebar-pinned";
export const SIDEBAR_PINNED_CHATS_KEY = "ytimesy-pinned-chats";
export const SIDEBAR_COLLAPSED_PROJECTS_KEY =
	"ytimesy-sidebar-collapsed-projects";

/** Self-contained: the first-paint script inlines it (src/features/app/first-paint.ts). */
export const parseCollapsedProjectIds = parseSeenChatKeys;

export function collapsedProjectStorageValue(ids: readonly string[]) {
	return seenChatStorageValue(ids);
}

export function projectFolderIsExpanded(input: {
	readonly projectId: string;
	readonly selectedProjectId?: string;
	readonly collapsedIds: readonly string[];
}): boolean {
	if (input.projectId !== input.selectedProjectId) return false;
	return !input.collapsedIds.includes(input.projectId);
}

export function toggleCollapsedProjectIds(
	collapsedIds: readonly string[],
	projectId: string,
): string[] {
	return collapsedIds.includes(projectId)
		? collapsedIds.filter((id) => id !== projectId)
		: [...collapsedIds, projectId];
}

export function withProjectExpanded(
	collapsedIds: readonly string[],
	projectId: string,
): string[] {
	return collapsedIds.filter((id) => id !== projectId);
}

export function sidebarIsPinnedInStorage(value: string | null): boolean {
	return value === "1";
}

export function sidebarPinnedStorageValue(pinned: boolean): "1" | "0" {
	return pinned ? "1" : "0";
}

/** Self-contained: the first-paint script inlines it (src/features/app/first-paint.ts). */
export const parsePinnedChatIds = parseSeenChatKeys;

export function pinnedChatStorageValue(ids: readonly string[]) {
	return seenChatStorageValue(ids);
}

export function togglePinnedChatIds(
	pinnedIds: readonly string[],
	chatId: string,
): string[] {
	return pinnedIds.includes(chatId)
		? pinnedIds.filter((id) => id !== chatId)
		: [...pinnedIds, chatId];
}

export function chatsWithPinnedFirst(
	chats: readonly SidebarChat[],
	pinnedIds: readonly string[],
): SidebarChat[] {
	const pinned = new Set(pinnedIds);
	const threads = chats.filter((chat) => chat.role !== "y2");
	return [
		...chats.filter((chat) => chat.role === "y2"),
		...threads.filter((chat) => pinned.has(chat.id)),
		...threads.filter((chat) => !pinned.has(chat.id)),
	];
}

export function selectedChatIdAfterDelete(input: {
	readonly chats: readonly { readonly id: string }[];
	readonly selectedChatId: string | undefined;
	readonly deletedChatId: string;
}): string | undefined {
	if (input.selectedChatId !== input.deletedChatId) {
		return input.selectedChatId;
	}
	return input.chats.find((chat) => chat.id !== input.deletedChatId)?.id;
}

export function withBusyChat(
	ids: readonly string[],
	chatId: string | undefined,
): string[] {
	if (!chatId || ids.includes(chatId)) return [...ids];
	return [...ids, chatId];
}

export function withoutBusyChat(
	ids: readonly string[],
	chatId: string | undefined,
): string[] {
	if (!chatId) return [...ids];
	return ids.filter((id) => id !== chatId);
}

export function composerBusyForOpenChat(input: {
	readonly openChatId: string | undefined;
	readonly busyChatIds: readonly string[];
}): boolean {
	return Boolean(
		input.openChatId && input.busyChatIds.includes(input.openChatId),
	);
}

export function sidebarChatIsRunning(input: {
	readonly chatId: string;
	readonly turnStatus?: SessionTurnStatus;
	readonly busyChatIds: readonly string[];
	readonly openChatId?: string;
	readonly openTurnStatus?: SessionTurnStatus;
}): boolean {
	if (input.busyChatIds.includes(input.chatId)) return true;
	if (input.chatId === input.openChatId) {
		return input.openTurnStatus === "running";
	}
	return input.turnStatus === "running";
}

export function withChatTurnStatus(
	chats: readonly SidebarChat[],
	chatId: string | undefined,
	turnStatus: SessionTurnStatus,
	/**
	 * What the read transcript waits on. Without it the row keeps what the last
	 * list said, which was read before this turn ended: a question then looked
	 * like a finish until the list was read again.
	 */
	waitingOn?: ChatWaitingOn | null,
): SidebarChat[] {
	if (!chatId) return [...chats];
	return chats.map((chat) =>
		chat.id === chatId
			? {
					...chat,
					turnStatus,
					...(waitingOn === undefined ? {} : { waitingOn }),
				}
			: chat,
	);
}

/**
 * A chat whose message the server holds for the project's setup, as it will
 * list it: in use, waiting for setup, named after the message when untitled.
 */
export function withChatHeldForSetup(
	chats: readonly SidebarChat[],
	chatId: string | undefined,
	text: string,
): SidebarChat[] {
	if (!chatId) return [...chats];
	return chats.map((chat) =>
		chat.id === chatId
			? {
					...chat,
					waitsForSetup: true,
					...(chat.unused ? { unused: false } : {}),
					title:
						chat.title === UNTITLED_SESSION_TITLE
							? sessionTitleFromText(text)
							: chat.title,
				}
			: chat,
	);
}

/**
 * A chat just sent to, as the server will list it once the send lands: running,
 * and named after its first message when it was untitled (claimChatForSend).
 */
export function withChatSent(
	chats: readonly SidebarChat[],
	chatId: string | undefined,
	text: string,
): SidebarChat[] {
	if (!chatId) return [...chats];
	return chats.map((chat) =>
		chat.id === chatId
			? {
					...chat,
					turnStatus: "running",
					...(chat.unused ? { unused: false } : {}),
					title:
						chat.title === UNTITLED_SESSION_TITLE
							? sessionTitleFromText(text)
							: chat.title,
				}
			: chat,
	);
}

export function listedChatTurnStatus(
	chats: readonly SidebarChat[],
	chatId: string,
): SessionTurnStatus {
	return chats.find((chat) => chat.id === chatId)?.turnStatus ?? "idle";
}

export function listedChatModelId(
	chats: readonly SidebarChat[],
	chatId: string,
): string {
	return chats.find((chat) => chat.id === chatId)?.listedModelId?.trim() ?? "";
}

export function listedChatHarnessId(
	chats: readonly SidebarChat[],
	chatId: string,
	fallback: AgentProviderId,
): AgentProviderId {
	return chats.find((chat) => chat.id === chatId)?.harnessId ?? fallback;
}

/** What the page knows of a chat, as far as its harness goes. */
export type ChatHarnessFacts = {
	readonly listedHarnessId?: AgentProviderId | null;
	readonly connectionProvider?: AgentProviderId | null;
	/** The chat's model, as its row or its view names it. */
	readonly listedModelId?: string | null;
	/** Its row, or this computer's own list, says it runs on a computer. */
	readonly onComputer?: boolean;
	/** The harness of a model the person picked for this chat in this page, while the chat has not changed its own since. */
	readonly chosenHarnessId?: AgentProviderId | null;
};

/**
 * The harness an opened chat's composer is on, from the chat alone; null while
 * neither its row nor its view says. Never the one of the chat open before it:
 * a chat on a computer names no harness in its row and no connection in its
 * view, so it took "codex" from a cloud chat, its own model was not offered,
 * and every message was refused. A computer's chats and models run on
 * ytimesy's own harness ("api").
 */
export function openedChatHarness(
	input: ChatHarnessFacts,
): AgentProviderId | null {
	if (
		input.onComputer ||
		(input.listedModelId && parseLocalRouteId(input.listedModelId))
	)
		return "api";
	return (
		input.chosenHarnessId ??
		input.listedHarnessId ??
		input.connectionProvider ??
		null
	);
}

/**
 * A running sibling keeps polling after the user switches chats. Skip the
 * open row (its own interval handles that) and any chat whose Send is still
 * in flight so the submit and the poll do not share a guest.
 */
export function backgroundTurnPollChatIds(input: {
	readonly chats: readonly SidebarChat[];
	readonly openChatId?: string;
	readonly busyChatIds: readonly string[];
}): string[] {
	return input.chats
		.filter((chat) => {
			if (chat.id === input.openChatId) return false;
			if (input.busyChatIds.includes(chat.id)) return false;
			return isTurnRunning(chat.turnStatus ?? "idle");
		})
		.map((chat) => chat.id);
}

/** How many of the open project's latest chats are read ahead of a click. */
export const READ_AHEAD_CHATS = 8;

/**
 * The open project's latest chats worth reading before they are opened: not
 * the open one, nor one whose view the page already holds or is reading.
 */
export function chatsToReadAhead(input: {
	readonly chats: readonly Pick<SidebarChat, "id">[];
	readonly openChatId?: string;
	readonly heldChatIds: ReadonlySet<string>;
	readonly limit?: number;
}): string[] {
	return input.chats
		.slice(0, input.limit ?? READ_AHEAD_CHATS)
		.map((chat) => chat.id)
		.filter((id) => id !== input.openChatId && !input.heldChatIds.has(id));
}

/**
 * The chat a project opens on by itself (a project switch, a page load, the
 * list arriving with nothing open): its latest, unless a new-chat draft is
 * on screen (the draft keeps the composer). Never the project's setup chat:
 * setup runs in the background and opens only when the person picks it (its
 * row, View, Rerun setup), and never the Super agent (in the sidebar, it
 * opens when picked); with nothing else, a new empty chat stays open.
 */
export function chatOpenedWithProject<
	Chat extends Pick<SidebarChat, "id" | "title" | "role">,
>(input: {
	readonly chats: readonly Chat[] | undefined;
	readonly composerDraft: boolean;
}): Chat | undefined {
	if (input.composerDraft) return undefined;
	return input.chats?.find(
		(chat) => chat.role !== "y2" && !isSetupChatTitle(chat.title),
	);
}

/**
 * The other projects' latest chats worth reading while the page is idle, so
 * switching to a project shows its chat at once: not the open project's,
 * nor one the page already holds or is reading.
 */
export function projectsLatestChatsToReadAhead(input: {
	readonly projects: readonly {
		readonly projectId: string;
		readonly chats: readonly Pick<SidebarChat, "id">[];
	}[];
	readonly openProjectId?: string;
	readonly heldChatIds: ReadonlySet<string>;
}): string[] {
	return input.projects.flatMap(({ projectId, chats }) => {
		const latest = chats[0]?.id;
		if (
			!latest ||
			projectId === input.openProjectId ||
			input.heldChatIds.has(latest)
		)
			return [];
		return [latest];
	});
}

export function sessionViewAppliesToOpenChat(input: {
	readonly openChatId?: string;
	readonly agentSessionId: string | null;
}): boolean {
	return Boolean(
		input.agentSessionId && input.agentSessionId === input.openChatId,
	);
}

/**
 * Whether a server view is held back because a new chat is being made. New
 * chat clears the selection and asks for the chat's id; until it lands, any
 * view that names a chat is the previously open one's (the new chat has no
 * id yet). Applied, it re-selected that old chat after the new one was
 * selected, so a first message stored in the new chat never showed.
 */
export function sessionViewHeldWhileCreatingChat(input: {
	readonly creatingChat: boolean;
	readonly agentSessionId: string | null;
}): boolean {
	return input.creatingChat && Boolean(input.agentSessionId);
}

/**
 * Whether a server view's queued state update still applies when it runs.
 * It runs during a later render (and again if React rebases it), so by then
 * the page may have opened another chat or started a new one; an update from
 * an older epoch must change nothing, or it re-selects the chat it came from.
 */
export function sessionViewUpdateIsCurrent(input: {
	readonly epoch: number;
	readonly currentEpoch: number;
}): boolean {
	return input.epoch === input.currentEpoch;
}

/**
 * Whether an unsent message returns to the composer on screen. It returns
 * only to the chat that sent it: a chat opened since (or a newer new-chat
 * draft, which shares the empty composer) must not receive it.
 */
export function unsentSendReturnsHere(input: {
	readonly sentEpoch: number;
	readonly currentEpoch: number;
	readonly sentChatId?: string;
	readonly openChatId?: string;
}): boolean {
	if (input.sentEpoch === input.currentEpoch) return true;
	return Boolean(input.sentChatId && input.sentChatId === input.openChatId);
}

/** A different project is open: none of the previous project's chat stays on screen. */
export function sessionWithoutOpenChat<
	T extends {
		readonly workspaceId: string | null;
		readonly agentSessionId: string | null;
		readonly selectedBranch?: string | null;
		readonly items: readonly SessionItem[];
		readonly turnStatus: SessionTurnStatus;
	},
>(session: T): T {
	return {
		...session,
		workspaceId: null,
		agentSessionId: null,
		selectedBranch: undefined,
		items: [],
		turnStatus: "idle",
	};
}

const activityMs = (chat: Pick<SidebarChat, "updatedAt">) => {
	const ms = chat.updatedAt ? Date.parse(chat.updatedAt) : Number.NaN;
	return Number.isNaN(ms) ? 0 : ms;
};

/** One project's chats as the sidebar received them. */
export type ProjectChats<P extends { readonly id: string }> = {
	readonly project: P;
	readonly chats: readonly SidebarChat[];
};

type RecentRow<P> = { readonly chat: SidebarChat; readonly project: P };

const newestFirst = <P>(rows: RecentRow<P>[]) =>
	rows.sort((a, b) => activityMs(b.chat) - activityMs(a.chat));

/**
 * Recent's Y² group: each Y project's Y² chat (src/domain/y-squared.ts), newest
 * activity first. Y² is the project's own overview, not a thread, so it never
 * mixes with recentSidebarChats; it cannot be pinned.
 */
export function recentY2Chats<P extends { readonly id: string }>(
	groups: readonly ProjectChats<P>[],
): RecentRow<P>[] {
	const rows = groups.flatMap(({ project, chats }) =>
		chats
			.filter((chat) => chat.role === "y2")
			.map((chat) => ({ chat, project })),
	);
	// Projects newest first; a project's own Super agents (its cloud one and
	// its computers') keep the order the list gave them.
	const projectAt = (projectId: string) =>
		Math.max(
			...rows
				.filter((row) => row.project.id === projectId)
				.map((row) => activityMs(row.chat)),
		);
	return rows
		.map((row, index) => ({ row, index }))
		.sort(
			(a, b) =>
				projectAt(b.row.project.id) - projectAt(a.row.project.id) ||
				(a.row.project.id === b.row.project.id ? a.index - b.index : 0),
		)
		.map(({ row }) => row);
}

/**
 * Every ordinary chat and Y thread across projects (not the Y² chats, see
 * recentY2Chats), newest activity first (pinned chats on top), each with the
 * project it belongs to.
 */
export function recentSidebarChats<P extends { readonly id: string }>(
	groups: readonly ProjectChats<P>[],
	pinnedIds: readonly string[] = [],
): RecentRow<P>[] {
	const rows = newestFirst(
		groups.flatMap(({ project, chats }) =>
			chats
				.filter((chat) => chat.role !== "y2")
				.map((chat) => ({ chat, project })),
		),
	);
	const pinned = new Set(pinnedIds);
	return [
		...rows.filter((row) => pinned.has(row.chat.id)),
		...rows.filter((row) => !pinned.has(row.chat.id)),
	];
}

/**
 * Recent's three sections. Y²: each Y project's Y² chat. Y: the other chats of
 * Y projects (a project is a Y project when its chats include a Y² chat), the
 * threads Y² watches. Plain: the chats of projects without Y. Y and plain
 * keep recentSidebarChats' order (pinned on top, then newest activity first);
 * a chat is in exactly one section, so a Y² that needs the person shows once.
 */
export function recentSections<P extends { readonly id: string }>(
	groups: readonly ProjectChats<P>[],
	pinnedIds: readonly string[] = [],
): { y2: RecentRow<P>[]; y: RecentRow<P>[]; plain: RecentRow<P>[] } {
	const y2 = recentY2Chats(groups);
	const yProjects = new Set(y2.map(({ project }) => project.id));
	const rows = recentSidebarChats(groups, pinnedIds);
	return {
		y2,
		y: rows.filter(({ project }) => yProjects.has(project.id)),
		plain: rows.filter(({ project }) => !yProjects.has(project.id)),
	};
}

/** Projects ordered by their newest chat's activity; projects without chats keep their order, last. */
export function projectsByRecentActivity<P extends { readonly id: string }>(
	projects: readonly P[],
	groups: readonly ProjectChats<P>[],
): P[] {
	const latest = new Map(
		groups.map(({ project, chats }) => [
			project.id,
			Math.max(0, ...chats.map(activityMs)),
		]),
	);
	return projects
		.map((project, index) => ({ project, index }))
		.sort(
			(a, b) =>
				(latest.get(b.project.id) ?? 0) - (latest.get(a.project.id) ?? 0) ||
				a.index - b.index,
		)
		.map(({ project }) => project);
}

/** Why a chat that is not running waits on the user. */
export type ChatWaitingOn =
	| "question"
	| "secret"
	| "push"
	| "plan"
	| "paused"
	| "computer"
	| "failed";

/**
 * A chat needs the user when its turn ended on a card only they can answer
 * (an ask_user question, a secret request, a push to approve, a proposed plan, a paused model
 * switch, a request to turn on computer use) and nothing was sent since, or when its last turn failed.
 */
export function chatWaitingOn(
	items: readonly SessionItem[],
	turnStatus: SessionTurnStatus,
): ChatWaitingOn | null {
	if (turnStatus === "running") return null;
	for (let index = items.length - 1; index >= 0; index--) {
		const item = items[index];
		if (!item || startsTurn(item)) break;
		if (item.kind === "userQuestion") return "question";
		if (item.kind === "secretRequest") return "secret";
		if (
			item.kind === "pushApproval" &&
			pushApprovalOutcome(items, item.id).answer === "pending"
		)
			return "push";
		if (item.kind === "planProposal") return "plan";
		if (item.kind === "computerUseRequest") return "computer";
		if (item.kind === "modelSwitch" && item.state === "awaitingApproval")
			return "paused";
	}
	return turnStatus === "failed" ? "failed" : null;
}

export function chatWaitingOnLabel(waitingOn: ChatWaitingOn) {
	return {
		question: "Has a question for you",
		secret: "Needs a secret",
		push: "Push waits for your approval",
		plan: "Plan waits for your approval",
		paused: "Paused for your approval",
		computer: "Wants to use your computer",
		failed: "Last run failed",
	}[waitingOn];
}

export type SidebarStatusGroup = "needs-you" | "working" | "done";

export function sidebarStatusGroup(input: {
	readonly running: boolean;
	readonly waitingOn?: ChatWaitingOn | null;
	/** A message waits for the project's setup: still to do, not done. */
	readonly waitsForSetup?: boolean;
	/** Created, queued or starting: no turn has settled yet (see SidebarChat.starting). */
	readonly starting?: boolean;
}): SidebarStatusGroup {
	if (input.running || input.waitsForSetup) return "working";
	if (input.waitingOn) return "needs-you";
	// Finished needs a settled turn: a thread that has not run yet is working.
	return input.starting ? "working" : "done";
}

/** Done rows shown before "Show N more". */
export const SIDEBAR_DONE_VISIBLE = 8;

/**
 * Rows split by status in order (Needs you, Working, Done), each keeping
 * the order it came in; Done shows its first SIDEBAR_DONE_VISIBLE rows
 * unless expanded.
 */
export function sidebarStatusSections<T>(
	rows: readonly T[],
	groupOf: (row: T) => SidebarStatusGroup,
	doneExpanded = false,
) {
	const byGroup = (group: SidebarStatusGroup) =>
		rows.filter((row) => groupOf(row) === group);
	const done = byGroup("done");
	return {
		needsYou: byGroup("needs-you"),
		working: byGroup("working"),
		done: doneExpanded ? done : done.slice(0, SIDEBAR_DONE_VISIBLE),
		doneTotal: done.length,
		doneHidden: doneExpanded
			? 0
			: Math.max(0, done.length - SIDEBAR_DONE_VISIBLE),
	};
}

/** Muted project dot colours (no settings yet): picked from the project id. */
export const PROJECT_COLORS = [
	"#6b8fd6",
	"#5fae8b",
	"#c56fb5",
	"#9a83d4",
	"#cf7d93",
	"#4fa8ad",
	"#c98a5e",
	"#8a9aa8",
] as const;

export function projectColor(projectId: string): string {
	let hash = 0;
	for (const char of projectId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
	return PROJECT_COLORS[hash % PROJECT_COLORS.length] as string;
}

/**
 * Whether a listed chat runs on a computer. The server's word wins (a chat
 * moved to the cloud keeps the computer model it last used until its next
 * message); without it the chat's computer or its computer model says so.
 */
export function chatRunsOnComputer(
	chat: Pick<SidebarChat, "executionPlace" | "deviceId" | "listedModelId">,
): boolean {
	if (chat.executionPlace) return chat.executionPlace === "device";
	return Boolean(
		chat.deviceId ||
			(chat.listedModelId && parseLocalRouteId(chat.listedModelId)),
	);
}
