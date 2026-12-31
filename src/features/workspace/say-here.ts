import {
	AT_COMPUTER_MS,
	HERE_EVERY_MS,
	hereFrame,
	pageRings,
} from "#/domain/person-presence";
import type { NoticeSettings } from "#/domain/thread-notices";
import { notificationPermission } from "../app/safe-notification";
import { noticeSettings, pageInFront } from "./notice-settings-store";

/** Shared by this browser's windows: when one of them last said the person is here. */
const SAID_KEY = "ytimesy-here";
const LOOK_EVERY_MS = 15_000;
/** Going from thread to thread is one frame, not one each. */
const SETTLE_MS = 1_500;
const INPUTS = ["pointerdown", "pointermove", "keydown", "wheel"] as const;

let phones: NoticeSettings | null = null;
let saidHere: number | null = null;

export function notePhones(next: NoticeSettings | null) {
	phones = next;
}

function savedAt(): number | null {
	try {
		const at = Number(window.localStorage.getItem(SAID_KEY));
		return Math.max(at || 0, saidHere ?? 0) || null;
	} catch {
		return saidHere;
	}
}

/** Whether this computer rings for a thread's end, or leaves it to the phone. */
export function ringsHere(setting: keyof NoticeSettings, now = Date.now()) {
	return pageRings({ phones, saidAt: savedAt(), setting, now });
}

/** The thread this window shows (useTurnFinishAlerts). */
let shown: string | null = null;
let shownChanged = () => {};
export function noteShownThread(chatId: string | null) {
	if (shown === chatId) return;
	shown = chatId;
	shownChanged();
}

/**
 * While a person is at this computer, says so over the hub socket (`send`,
 * false when it is not open), with the thread in front of them. In the desktop
 * app the computer's own idle time counts, so working in another window is
 * being here; a browser knows only its own page. Returns how to stop.
 */
export function sayHere(send: (frame: string) => boolean): () => void {
	let inputAt = Date.now();
	let last: { at: number; frame: string } | null = null;
	let settle: ReturnType<typeof setTimeout> | undefined;
	let stopped = false;
	const input = () => {
		// Back after a while: said at once, not at the next look.
		const back = Date.now() - inputAt >= AT_COMPUTER_MS;
		inputAt = Date.now();
		if (back) soon();
	};
	const idleMs = async () => {
		const own = pageInFront() ? Date.now() - inputAt : Number.POSITIVE_INFINITY;
		const system = await window.ytimesyDesktop
			?.idleSeconds?.()
			.catch(() => null);
		return typeof system === "number" ? system * 1_000 : own;
	};
	const look = async () => {
		const idle = await idleMs();
		if (stopped) return;
		const here = idle < AT_COMPUTER_MS;
		if (!here) return;
		const may = notificationPermission() === "granted";
		const { needsYou, finished } = noticeSettings();
		const frame = hereFrame({
			chatId: pageInFront() ? shown : null,
			needsYou: may && needsYou,
			finished: may && finished,
		});
		const now = Date.now();
		if (last?.frame === frame && now - last.at < HERE_EVERY_MS) return;
		if (!send(frame)) return;
		last = { at: now, frame };
		saidHere = now;
		try {
			window.localStorage.setItem(SAID_KEY, String(now));
		} catch {
			// Storage blocked: this window knows its own.
		}
	};
	const soon = () => {
		clearTimeout(settle);
		settle = setTimeout(() => void look(), SETTLE_MS);
	};
	soon();
	shownChanged = soon;
	const every = setInterval(() => void look(), LOOK_EVERY_MS);
	for (const name of INPUTS)
		window.addEventListener(name, input, { passive: true });
	window.addEventListener("focus", soon);
	window.addEventListener("blur", soon);
	return () => {
		stopped = true;
		if (shownChanged === soon) shownChanged = () => {};
		clearTimeout(settle);
		clearInterval(every);
		for (const name of INPUTS) window.removeEventListener(name, input);
		window.removeEventListener("focus", soon);
		window.removeEventListener("blur", soon);
	};
}
