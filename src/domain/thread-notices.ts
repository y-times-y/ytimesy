import { type ChatWaitingOn, chatWaitingOnLabel } from "./sidebar-chats";

/**
 * What a notification about a thread says and when it shows. One set of rules
 * for the desktop app, the browser and the phone, so all three say the same.
 */
export type ThreadOutcome = "finished" | "failed" | "needs-you";

export type NoticeSettings = {
	readonly needsYou: boolean;
	readonly finished: boolean;
};

export const NOTICE_DEFAULTS: NoticeSettings = {
	needsYou: true,
	finished: true,
};

/** The switches in Settings, in order, with the same words on every device. */
export const NOTICE_SWITCHES = [
	{
		setting: "needsYou",
		title: "Your agent is waiting for you",
		hint: "A question, an approval or a failed run",
	},
	{
		setting: "finished",
		title: "Your agent is done",
		hint: "Its work is ready to look at",
	},
] as const satisfies readonly {
	setting: keyof NoticeSettings;
	title: string;
	hint: string;
}[];

/** A failed turn waits for the person too, so it goes with "needs you". */
export function noticeSetting(outcome: ThreadOutcome): keyof NoticeSettings {
	return outcome === "finished" ? "finished" : "needsYou";
}

/** The line under the thread's title. */
export function noticeBody(
	outcome: ThreadOutcome,
	waitingOn?: ChatWaitingOn | null,
): string {
	if (outcome === "finished") return "Finished";
	if (outcome === "failed") return "Failed";
	return waitingOn && waitingOn !== "failed"
		? chatWaitingOnLabel(waitingOn)
		: "Needs you";
}

/** Saved settings, or the defaults for anything unreadable. */
export function parseNoticeSettings(saved: string | null): NoticeSettings {
	try {
		const value = JSON.parse(saved ?? "{}") as Partial<NoticeSettings> | null;
		return {
			needsYou: value?.needsYou !== false,
			finished: value?.finished !== false,
		};
	} catch {
		return NOTICE_DEFAULTS;
	}
}

/** The thread a focused window shows, shared between this browser's windows. */
export type Looking = { readonly chatId: string; readonly at: number };

/** How often a focused window says what it shows, and how long that counts. */
export const LOOKING_BEAT_MS = 20_000;
export const LOOKING_FRESH_MS = 60_000;

export function parseLooking(saved: string | null): Looking | null {
	try {
		const value = JSON.parse(saved ?? "null") as Partial<Looking> | null;
		return typeof value?.chatId === "string" && typeof value.at === "number"
			? { chatId: value.chatId, at: value.at }
			: null;
	} catch {
		return null;
	}
}

/** Whether to notify: the switch is on and nobody is looking at that thread. */
export function noticeShows(input: {
	readonly chatId: string;
	readonly outcome: ThreadOutcome;
	readonly settings: NoticeSettings;
	/** The thread this focused window shows, if any. */
	readonly onScreen: string | null;
	/** What another window last said it shows. */
	readonly elsewhere: Looking | null;
	readonly now: number;
}): boolean {
	if (!input.settings[noticeSetting(input.outcome)]) return false;
	if (input.onScreen === input.chatId) return false;
	const { elsewhere } = input;
	return !(
		elsewhere?.chatId === input.chatId &&
		Math.abs(input.now - elsewhere.at) < LOOKING_FRESH_MS
	);
}
