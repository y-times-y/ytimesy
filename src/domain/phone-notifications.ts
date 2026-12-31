import { z } from "zod";
import type { ComputerThreadEnd } from "./computer-thread-end";
import type { SessionTurnStatus } from "./session-item";
import type { ChatWaitingOn } from "./sidebar-chats";
import { noticeBody, noticeSetting } from "./thread-notices";
import { endedTurnOutcome, turnGoesUnsaid } from "./turn-finish-alerts";
import { SUPER_AGENT_NAME } from "./y-squared";

/**
 * Notifications on the phone (packages/mobile) when a thread's turn ends: the
 * same rules and words as the web's (thread-notices.ts), decided on the server
 * because the app is not running.
 */
export const PHONE_NOTIFICATIONS_PATH = "/api/phone/notifications";
/** The Android channel the app makes and the server names. */
export const PHONE_NOTIFICATION_CHANNEL = "threads";

export const phoneNotificationSettings = z.object({
	needsYou: z.boolean(),
	finished: z.boolean(),
});
export type PhoneNotificationSettings = z.infer<
	typeof phoneNotificationSettings
>;

/** What the app sends each time it starts, and when a switch changes. */
export const phoneRegistration = phoneNotificationSettings.extend({
	token: z
		.string()
		.max(200)
		.regex(/^Expo(nent)?PushToken\[[\w-]{8,}\]$/),
});
export type PhoneRegistration = z.infer<typeof phoneRegistration>;

/** The thread a notification opens. */
const projectThread = z.object({
	projectId: z.string().min(1),
	sessionId: z.string().min(1),
});
/** A thread only a computer holds: the phone reads it from that computer. */
const computerThread = z.object({
	deviceId: z.string().min(1),
	sessionId: z.string().min(1),
});
export const notificationThread = z.union([projectThread, computerThread]);
export type NotificationThread = z.infer<typeof notificationThread>;

/** A thread whose turn just ended, as the server reads it. */
export type EndedThread = z.infer<typeof projectThread> & {
	readonly title: string;
	readonly superAgent: boolean;
	/** The person's message started the turn, not a wake of its own. */
	readonly asked: boolean;
	/** Another turn or a waiting message follows at once. */
	readonly goesOn: boolean;
	readonly turnStatus: SessionTurnStatus;
	readonly waitingOn: ChatWaitingOn | null;
};

export type PhoneNotice = {
	readonly setting: keyof PhoneNotificationSettings;
	readonly title: string;
	readonly body: string;
	readonly thread: NotificationThread;
};

/** What the person's phones say about it, or null for nothing. */
export function phoneNotice(ended: EndedThread): PhoneNotice | null {
	if (turnGoesUnsaid(ended)) return null;
	const outcome = endedTurnOutcome(ended);
	return {
		setting: noticeSetting(outcome),
		title: ended.superAgent ? SUPER_AGENT_NAME : ended.title,
		body: noticeBody(outcome, ended.waitingOn),
		thread: { projectId: ended.projectId, sessionId: ended.sessionId },
	};
}

/** The same for a thread only a computer holds: its title stays there. */
export function computerPhoneNotice(input: {
	readonly deviceId: string;
	readonly platform: string | null;
	readonly sessionId: string;
	readonly end: ComputerThreadEnd;
}): PhoneNotice {
	const waitingOn = input.end === "finished" ? null : input.end;
	const outcome = endedTurnOutcome({ waitingOn });
	return {
		setting: noticeSetting(outcome),
		title: `A thread on your ${input.platform === "darwin" ? "Mac" : "computer"}`,
		body: noticeBody(outcome, waitingOn),
		thread: { deviceId: input.deviceId, sessionId: input.sessionId },
	};
}
