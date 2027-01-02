import { z } from "zod";
import type { SessionTurnStatus } from "./session-item";
import type { ChatWaitingOn } from "./sidebar-chats";
import { noticeBody, noticeSetting } from "./thread-notices";
import { endedTurnOutcome } from "./turn-finish-alerts";
import { SUPER_AGENT_NAME } from "./y-squared";

/**
 * Notifications on the phone (packages/mobile) when a thread's turn ends: the
 * same rules and words as the web's (thread-notices.ts), decided on the server
 * because the app is not running.
 */
export const PHONE_NOTIFICATIONS_PATH = "/api/phone/notifications";
/** What the box of every agent shows now (phone-agents.ts). */
export const PHONE_AGENTS_PATH = "/api/phone/agents";
/** The Android channel the app makes and the server names. */
export const PHONE_NOTIFICATION_CHANNEL = "threads";

export const phoneNotificationSettings = z.object({
	needsYou: z.boolean(),
	finished: z.boolean(),
	/** The one quiet notification of every agent (phone-agents.ts). */
	working: z.boolean().default(false),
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
	/** Where the box on this iPhone's Lock Screen is reached; none without one. */
	liveToken: z
		.string()
		.regex(/^[0-9a-f]{32,400}$/)
		.nullish(),
});
export type PhoneRegistration = z.infer<typeof phoneRegistration>;

/** The thread a notification opens. */
export const notificationThread = z.object({
	projectId: z.string().min(1),
	sessionId: z.string().min(1),
});
export type NotificationThread = z.infer<typeof notificationThread>;

/** A thread whose turn just ended, as the server reads it. */
export type EndedThread = NotificationThread & {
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
	readonly setting: "needsYou" | "finished";
	readonly title: string;
	readonly body: string;
	readonly thread: NotificationThread;
};

/** What the person's phones say about it, or null for nothing. */
export function phoneNotice(ended: EndedThread): PhoneNotice | null {
	const outcome = endedTurnOutcome(ended);
	if (
		outcome !== "needs-you" &&
		(ended.goesOn || (ended.superAgent && !ended.asked))
	)
		return null;
	return {
		setting: noticeSetting(outcome),
		title: ended.superAgent ? SUPER_AGENT_NAME : ended.title,
		body: noticeBody(outcome, ended.waitingOn),
		thread: { projectId: ended.projectId, sessionId: ended.sessionId },
	};
}
