import { useSyncExternalStore } from "react";
import {
	LOOKING_BEAT_MS,
	type NoticeSettings,
	parseLooking,
	parseNoticeSettings,
} from "#/domain/thread-notices";

/** This browser's (or app's) notification switches, and what its windows show. */
const SETTINGS_KEY = "ytimesy-notices";
const LOOKING_KEY = "ytimesy-looking";
const listeners = new Set<() => void>();

function read(key: string): string | null {
	try {
		return window.localStorage.getItem(key);
	} catch {
		return null;
	}
}

function write(key: string, value: string | null) {
	try {
		if (value === null) window.localStorage.removeItem(key);
		else window.localStorage.setItem(key, value);
	} catch {
		// Storage blocked: the defaults hold.
	}
}

let cached: { raw: string | null; settings: NoticeSettings } | null = null;
let blocked: NoticeSettings | null = null;

export function noticeSettings(): NoticeSettings {
	if (blocked) return blocked;
	const raw = read(SETTINGS_KEY);
	if (cached?.raw !== raw) cached = { raw, settings: parseNoticeSettings(raw) };
	return (cached as { settings: NoticeSettings }).settings;
}

export function setNoticeSettings(change: Partial<NoticeSettings>) {
	const next = { ...noticeSettings(), ...change };
	const raw = JSON.stringify(next);
	write(SETTINGS_KEY, raw);
	// Without storage the choice holds for as long as the page does.
	blocked = read(SETTINGS_KEY) === raw ? null : next;
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	window.addEventListener("storage", listener);
	return () => {
		listeners.delete(listener);
		window.removeEventListener("storage", listener);
	};
}

/** Undefined on the server and while hydrating. */
export function useNoticeSettings(): NoticeSettings | undefined {
	return useSyncExternalStore(subscribe, noticeSettings, () => undefined);
}

/** What this window last said it shows (announceLooking). */
let said: string | null = null;

/** What another window of this browser last said it shows. */
export function lookingElsewhere() {
	const raw = read(LOOKING_KEY);
	return raw === said ? null : parseLooking(raw);
}

/** Whether a person can be looking at this page: it is shown and in front. */
export function pageInFront() {
	return !document.hidden && document.hasFocus();
}

/**
 * Says which thread this window shows while it is in front, so another window
 * does not notify about it. Returns how to stop saying it.
 */
export function announceLooking(chatId: string | null): () => void {
	const say = () => {
		if (chatId && pageInFront()) {
			said = JSON.stringify({ chatId, at: Date.now() });
			write(LOOKING_KEY, said);
		} else hush();
	};
	// Only what this window said is taken back: another may be in front by now.
	const hush = () => {
		if (said !== null && read(LOOKING_KEY) === said) write(LOOKING_KEY, null);
		said = null;
	};
	say();
	const beat = setInterval(say, LOOKING_BEAT_MS);
	window.addEventListener("focus", say);
	window.addEventListener("blur", say);
	window.addEventListener("pagehide", hush);
	document.addEventListener("visibilitychange", say);
	return () => {
		clearInterval(beat);
		window.removeEventListener("focus", say);
		window.removeEventListener("blur", say);
		window.removeEventListener("pagehide", hush);
		document.removeEventListener("visibilitychange", say);
		hush();
	};
}
