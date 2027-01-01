import type { MachineSizeId } from "#/domain/machine-size";
import type { SessionTurnStatus } from "#/domain/session-item";
import { type ChatWaitingOn, sidebarStatusGroup } from "#/domain/sidebar-chats";
import { threadLabel } from "#/domain/thread-label";
import type { ComputerPlace } from "./computer";

export type Project = {
	readonly id: string;
	readonly name?: string | null;
	readonly fullName: string;
	readonly branch: string;
	readonly repositoryId?: number | null;
	readonly installationId?: number | null;
	/** What its threads' machines get unless they are given another. */
	readonly machineSize?: MachineSizeId | null;
	/** It is on the person's computer, not in the account. */
	readonly computer?: ComputerPlace;
};

/** One row of `listProjectAgentSessions`, with the project it was listed for. */
export type Chat = {
	readonly id: string;
	readonly projectId: string;
	readonly title: string;
	readonly turnStatus: SessionTurnStatus;
	readonly listedModelId?: string | null;
	readonly harnessId?: string | null;
	readonly updatedAt?: string | null;
	readonly workspaceId?: string | null;
	readonly workingBranch?: string | null;
	readonly waitingOn?: ChatWaitingOn | null;
	readonly workingSince?: string | null;
	readonly unused?: boolean;
	readonly starting?: boolean;
	readonly waitsForSetup?: boolean;
	readonly threadNumber?: number | null;
	readonly role?: "y2";
	/** The size its own machine was given; absent when it takes the project's. */
	readonly machineSize?: MachineSizeId | null;
	/** The computer that holds it, for a thread that is not in the account. */
	readonly deviceId?: string;
	readonly computerName?: string | null;
	readonly executionPlace?: "cloud" | "device" | null;
};

export function projectName(project: Project | undefined) {
	return project?.name || project?.fullName.split("/").at(-1) || "Project";
}

/** "web-2"; a computer numbers none of its threads, so there the project's name. */
export const chatLabel = (project: string, chat: Chat) =>
	chat.deviceId ? project : threadLabel(project, chat);

/** Whether a thread can be started there from the phone. */
export const canStartIn = ({ computer }: Project) =>
	!computer || (computer.device.online && computer.folderId !== undefined);

/** Its agent works, or one of its helpers does while the agent waits for them. */
export const isRunning = (
	chat: Pick<Chat, "turnStatus" | "starting" | "workingSince">,
) =>
	chat.turnStatus === "running" ||
	chat.starting === true ||
	Boolean(chat.workingSince);

/** A row with what its open thread just learned: a turn that ended takes its clock along. */
export const notedChat = (chat: Chat, patch: Partial<Chat>): Chat => ({
	...chat,
	...patch,
	...(chat.turnStatus === "running" &&
	patch.turnStatus &&
	patch.turnStatus !== "running"
		? { workingSince: null }
		: {}),
});

export const sectionOf = (chat: Chat) =>
	sidebarStatusGroup({ ...chat, running: isRunning(chat) });

const time = (value: string | null | undefined) => Date.parse(value ?? "") || 0;

/** Listed chats: those in use, newest activity first. */
export function listedChats(chats: readonly Chat[]) {
	return chats
		.filter((chat) => !chat.unused || chat.waitsForSetup)
		.sort((a, b) => time(b.updatedAt) - time(a.updatedAt));
}

/** When a chat's reply was last read here, and since when this phone counts. */
export type SeenMarks = {
	readonly since: number;
	readonly at: Readonly<Record<string, number>>;
};

export function isUnread(chat: Chat, seen: SeenMarks) {
	return (
		chat.turnStatus === "completed" &&
		time(chat.updatedAt) > Math.max(seen.since, seen.at[chat.id] ?? 0)
	);
}

/** The marks with this chat read; marks of chats no longer listed fall off. */
export function withSeen(
	seen: SeenMarks,
	chat: Chat,
	listed: readonly Chat[],
	now = Date.now(),
): SeenMarks {
	const ids = new Set(listed.map(({ id }) => id));
	const kept = Object.entries(seen.at).filter(([id]) => ids.has(id));
	const read = Math.max(now, time(chat.updatedAt));
	return { ...seen, at: { ...Object.fromEntries(kept), [chat.id]: read } };
}

/** "2 working · 1 needs you", the line under a Super agent. */
export function crewSummary(threads: readonly Chat[]) {
	const working = threads.filter((c) => sectionOf(c) === "working").length;
	const waiting = threads.filter((c) => sectionOf(c) === "needs-you").length;
	const parts = [
		...(working ? [`${working} working`] : []),
		...(waiting ? [`${waiting} ${waiting === 1 ? "needs" : "need"} you`] : []),
	];
	if (parts.length) return parts.join(" · ");
	if (!threads.length) return "No threads yet";
	return `All idle · ${threads.length} ${threads.length === 1 ? "thread" : "threads"}`;
}

/** "12s", "1m 12s", "1h 5m". */
export function elapsed(since: string, now = Date.now()) {
	const seconds = Math.max(0, Math.floor((now - time(since)) / 1000));
	if (seconds < 60) return `${seconds}s`;
	if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
	return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
}
