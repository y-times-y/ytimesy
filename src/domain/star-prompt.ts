/**
 * The "Star on GitHub" card (src/features/workspace/star-prompt.tsx): asked
 * only of engaged people, at a quiet moment, at most once per app session, and
 * never again once they star or dismiss it.
 */

export const STAR_REPOSITORY = { owner: "y-times-y", name: "ytimesy" } as const;
export const STAR_REPOSITORY_URL = `https://github.com/${STAR_REPOSITORY.owner}/${STAR_REPOSITORY.name}`;

/** Messages sent (any chat, cloud or on this computer) before the card may show. */
export const STAR_PROMPT_MIN_MESSAGES = 6;
/** No click, key press or scroll for this long: usually while an agent works. */
export const STAR_PROMPT_IDLE_MS = 30_000;

/** Why the card never shows again for an account. */
export type StarPromptDecision =
	| "dismissed"
	| "starred"
	| "opened"
	| "already-starred";

export function starPromptEligible(input: {
	readonly messagesSent: number;
	readonly shownThisSession: boolean;
	/** The account dismissed it, starred, or had already starred. */
	readonly decided: boolean;
}) {
	return (
		input.messagesSent >= STAR_PROMPT_MIN_MESSAGES &&
		!input.shownThisSession &&
		!input.decided
	);
}

type CountStorage = Pick<Storage, "getItem" | "setItem">;
const MESSAGES_SENT_KEY = "ytimesy.messages-sent";

/**
 * Sends are counted on this device: local chats never reach the server, and
 * the count only has to say "this person uses ytimesy", not be exact.
 */
export function readMessagesSent(storage: CountStorage | undefined) {
	try {
		const value = Number(storage?.getItem(MESSAGES_SENT_KEY) ?? 0);
		return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
	} catch {
		return 0;
	}
}

/** This browser's local storage, or undefined on the server or when it is blocked. */
export function messageCountStorage(): CountStorage | undefined {
	try {
		return typeof window === "undefined" ? undefined : window.localStorage;
	} catch {
		return undefined;
	}
}

export function recordMessageSent(storage: CountStorage | undefined) {
	try {
		storage?.setItem(MESSAGES_SENT_KEY, String(readMessagesSent(storage) + 1));
	} catch {
		// Private mode or a full quota: the card just waits longer.
	}
}

/**
 * Calls onIdle once, after idleMs with no input(). When the moment is busy
 * (a menu, a dialog, a typed draft in focus) it waits another full period.
 */
export function createIdleWatch(options: {
	readonly idleMs: number;
	readonly blocked: () => boolean;
	readonly onIdle: () => void;
}) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let done = false;
	const arm = () => {
		if (timer !== undefined) clearTimeout(timer);
		timer = setTimeout(() => {
			if (done) return;
			if (options.blocked()) {
				arm();
				return;
			}
			done = true;
			options.onIdle();
		}, options.idleMs);
	};
	arm();
	return {
		input: () => {
			if (!done) arm();
		},
		stop: () => {
			done = true;
			if (timer !== undefined) clearTimeout(timer);
		},
	};
}

/** The overlays that make a moment busy (the same set the browser inspector waits for). */
const OPEN_OVERLAY =
	'[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]';

type FocusedElement = {
	readonly tagName: string;
	readonly value?: string;
	readonly textContent?: string | null;
	readonly isContentEditable?: boolean;
};

/** A menu, dialog or popover is open, or a text field (the composer) has focus with text in it. */
export function starPromptBusy(doc: {
	querySelector(selector: string): unknown;
	readonly activeElement: FocusedElement | null;
}) {
	if (doc.querySelector(OPEN_OVERLAY)) return true;
	const active = doc.activeElement;
	if (!active) return false;
	const typed =
		active.tagName === "TEXTAREA" || active.tagName === "INPUT"
			? active.value
			: active.isContentEditable
				? active.textContent
				: null;
	return Boolean(typed?.trim());
}

/** GET /user/starred/{owner}/{repo}: 204 starred, 404 not (or not allowed to say). */
export function alreadyStarredFromStatus(status: number) {
	return status === 204;
}

export type StarResult = "starred" | "not-allowed" | "failed";

/** PUT /user/starred/{owner}/{repo}. 403/404: the token may not star (no Starring permission). */
export function starResultFromStatus(status: number): StarResult {
	if (status === 204 || status === 304) return "starred";
	if (status === 401 || status === 403 || status === 404) return "not-allowed";
	return "failed";
}
