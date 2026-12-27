import { z } from "zod";
import type { SessionTurnStatus } from "./session-item";
import { type ChatWaitingOn, chatWaitingOnLabel } from "./sidebar-chats";
import { endedTurnOutcome, finishedChatBody } from "./turn-finish-alerts";
import { SUPER_AGENT_NAME } from "./y-squared";

/**
 * Notifications on the phone (packages/mobile) when a thread's turn ends: the
 * same rules as the web's finish alerts (turn-finish-alerts.ts), decided on
 * the server because the app is not running.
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
	readonly setting: keyof PhoneNotificationSettings;
	readonly title: string;
	readonly body: string;
	readonly thread: NotificationThread;
};

/** What the person's phones say about it, or null for nothing. */
export function phoneNotice(ended: EndedThread): PhoneNotice | null {
	const outcome = endedTurnOutcome(ended);
	const needsYou = outcome === "needs-you";
	if (!needsYou && (ended.goesOn || (ended.superAgent && !ended.asked)))
		return null;
	return {
		// A failed turn waits for the person too.
		setting: outcome === "finished" ? "finished" : "needsYou",
		title: ended.superAgent ? SUPER_AGENT_NAME : ended.title,
		body:
			needsYou && ended.waitingOn
				? chatWaitingOnLabel(ended.waitingOn)
				: finishedChatBody(outcome),
		thread: { projectId: ended.projectId, sessionId: ended.sessionId },
	};
}
