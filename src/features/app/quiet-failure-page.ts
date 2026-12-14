import { normalizeChatTitle } from "#/domain/chat-title";
import { desktopBridge } from "#/domain/desktop-bridge";
import type { QuietFailureInput } from "#/domain/quiet-failure";
import { reportQuietFailure } from "./quiet-failure-report";
import {
	createQuietFailureWatch,
	type QuietFailureWatch,
} from "./quiet-failure-watch";
import { currentModelLook } from "./quiet-model-look";

/**
 * The page's side of the quiet-failure watch (docs/quiet-failures.md). It
 * listens on the window in the capture phase, so it sees a person's click or
 * key before any control's own handler, and tells the watch which control was
 * used and how its effect looks on the page. Once a second it ticks the watch
 * and looks at the open chat's place and model. Toasts are read as they
 * appear; page errors only after the page has loaded. What is typed, titles
 * and ids are read here to look for the effect and never leave the page.
 */

const TICK_MS = 1_000;
const SEND = 'button.session-send[aria-label="Send"]';
const STOP = 'button.session-send[aria-label="Stop"]';
const COMPOSER_TEXT = ".session-composer textarea";

const css = (value: string) =>
	typeof CSS !== "undefined" && CSS.escape
		? CSS.escape(value)
		: value.replace(/["\\]/g, "\\$&");

/** A short piece of a message to find it on the page: its first line, at most 40 characters. */
export function messageSnippet(text: string) {
	return (text.split("\n").find((line) => line.trim()) ?? "")
		.trim()
		.slice(0, 40);
}

function userMessages(doc: Document, snippet: string, sendingOnly: boolean) {
	return Array.from(
		doc.querySelectorAll<HTMLElement>(
			sendingOnly
				? '[data-role="user"][data-sending="true"]'
				: '[data-role="user"]',
		),
	).some((element) => (element.textContent ?? "").includes(snippet));
}

function chatRow(doc: Document, chatId: string) {
	return doc.querySelector(
		`li.sidebar-chat-row[data-chat-id="${css(chatId)}"]`,
	);
}

/** The open chat's id from the path ("/…/thread/<id>"), else null. */
export function openChatId(pathname: string) {
	const match = /\/thread\/([^/?#]+)/.exec(pathname);
	return match?.[1] ?? null;
}

/**
 * The place the open chat's toggle shows against the one its sidebar row
 * holds (the computer mark comes from the chat list of the server and the
 * computer). Null when either is not on the page or a move is under way.
 */
export function placeLook(doc: Document, pathname: string) {
	const chatId = openChatId(pathname);
	if (!chatId) return null;
	const group = doc.querySelector(
		'[data-kind="chat-place"] [role="radiogroup"]',
	);
	const row = chatRow(doc, chatId);
	if (!group || !row || group.getAttribute("aria-busy") === "true") return null;
	const active = group
		.querySelector('[role="radio"][aria-checked="true"]')
		?.getAttribute("data-option");
	if (active !== "device" && active !== "cloud") return null;
	const heldOnComputer = Boolean(row.querySelector('[data-meta="computer"]'));
	return { chatId, mismatched: heldOnComputer !== (active === "device") };
}

/** What a click used, and how its effect looks; null for anything not watched. */
function clicked(
	watch: QuietFailureWatch,
	doc: Document,
	target: Element,
	now: number,
	sendFrom: (now: number) => void,
) {
	const option = target.closest("[data-model-option]");
	if (option && !(option as HTMLButtonElement).disabled) {
		const label =
			(option.getAttribute("title") ?? "").split(" · ")[0]?.trim() ||
			(option.textContent ?? "").trim();
		if (!label) return;
		watch.used(
			"model-pick",
			() =>
				(
					doc.getElementById("session-harness-select")?.textContent ?? ""
				).includes(label),
			now,
		);
		return;
	}
	const radio = target.closest('[data-kind="chat-place"] [role="radio"]');
	if (radio) {
		const choice = radio.getAttribute("data-option");
		if (
			!choice ||
			radio.getAttribute("aria-checked") === "true" ||
			radio.getAttribute("aria-disabled") === "true" ||
			radio.getAttribute("data-disabled") === "true"
		)
			return;
		const toasts = doc.querySelectorAll("[data-sonner-toast]").length;
		watch.used(
			"place-toggle",
			() => {
				const strip = doc.querySelector('[data-kind="chat-place"]');
				return Boolean(
					strip?.querySelector(
						`[role="radio"][data-option="${css(choice)}"][aria-checked="true"]`,
					) ||
						strip?.querySelector('.chat-place-targets, [role="alert"]') ||
						strip?.querySelector('[role="radiogroup"][aria-busy="true"]') ||
						doc.querySelectorAll("[data-sonner-toast]").length > toasts,
				);
			},
			now,
		);
		return;
	}
	const archive = target.closest('button[aria-label^="Archive "]');
	const archivedRow = archive?.closest("li.sidebar-chat-row[data-chat-id]");
	if (archivedRow) {
		const chatId = archivedRow.getAttribute("data-chat-id") ?? "";
		watch.used("archive", () => !chatRow(doc, chatId), now);
		return;
	}
	if (target.closest(".sidebar-section-add")) {
		const before = doc.location.pathname;
		watch.used(
			"new-chat",
			() => {
				const path = doc.location.pathname;
				return (
					path !== before ||
					(!openChatId(path) && Boolean(doc.querySelector(".session-composer")))
				);
			},
			now,
		);
		return;
	}
	const stop = target.closest(STOP);
	if (stop) {
		watch.used("stop", () => !doc.querySelector(STOP), now);
		return;
	}
	if (target.closest(SEND)) sendFrom(now);
}

/** What the desktop app tells the page that is a quiet failure (it reports nothing itself). */
export function appEventQuietFailure(name: string): QuietFailureInput | null {
	return name === "state_mismatch_model"
		? { kind: "state-mismatch", field: "model" }
		: null;
}

export function startQuietFailurePage(
	options: {
		readonly win?: Window;
		readonly report?: (input: QuietFailureInput) => void;
		readonly now?: () => number;
	} = {},
) {
	const win = options.win ?? window;
	const doc = win.document;
	const now = options.now ?? Date.now;
	const watch = createQuietFailureWatch(
		options.report ?? ((input) => reportQuietFailure(input)),
	);

	/** A send from the composer: its text shows in the chat, then its chat or computer takes it. */
	const sendFrom = (at: number) => {
		const field = doc.querySelector<HTMLTextAreaElement>(COMPOSER_TEXT);
		const text = field?.value ?? "";
		const snippet = messageSnippet(text);
		// A slash command runs instead of sending; a disabled Send shows its reason.
		if (!snippet || snippet.startsWith("/")) return;
		if (doc.querySelector<HTMLButtonElement>(SEND)?.disabled) return;
		// The chat it showed in (a new chat's path changes on its first send).
		let shownIn: string | null = null;
		watch.used(
			"send",
			() => {
				const shown = userMessages(doc, snippet, false);
				if (shown) shownIn ??= doc.location.pathname;
				return shown;
			},
			at,
			{
				// Taken: still in its chat and no longer marked sending. A message
				// taken back out of the chat (a failed send) was not delivered.
				// Another chat open now: nothing to tell.
				delivered: () =>
					doc.location.pathname !== shownIn ||
					(userMessages(doc, snippet, false) &&
						!userMessages(doc, snippet, true)),
			},
		);
	};

	const onClick = (event: Event) => {
		const target = event.target;
		if (target instanceof Element) clicked(watch, doc, target, now(), sendFrom);
	};
	const onKey = (event: KeyboardEvent) => {
		if (event.key !== "Enter" || event.isComposing || event.shiftKey) return;
		const target = event.target;
		if (!(target instanceof Element)) return;
		if (target.matches(COMPOSER_TEXT)) {
			sendFrom(now());
			return;
		}
		if (target.matches("input.sidebar-chat-edit")) {
			const input = target as HTMLInputElement;
			const chatId =
				input.closest("li.sidebar-chat-row")?.getAttribute("data-chat-id") ??
				"";
			const title = normalizeChatTitle(input.value);
			const original = normalizeChatTitle(
				(input.getAttribute("aria-label") ?? "").replace(/^Rename /, ""),
			);
			if (!chatId || !title || title === original) return;
			watch.used(
				"rename",
				() =>
					normalizeChatTitle(
						chatRow(doc, chatId)?.querySelector(".sidebar-chat-title")
							?.textContent,
					) === title,
				now(),
			);
		}
	};
	const onChange = (event: Event) => {
		const input = event.target;
		if (
			!(input instanceof HTMLInputElement) ||
			input.type !== "file" ||
			!input.closest(".session-controls") ||
			!input.files?.length
		)
			return;
		const before = doc.querySelectorAll(".attachment-tiles li").length;
		watch.used(
			"attach",
			() =>
				doc.querySelectorAll(".attachment-tiles li").length > before ||
				Boolean(doc.querySelector('.session-attachment-error[role="alert"]')),
			now(),
		);
	};
	const onError = (event: ErrorEvent) => {
		// A failed image or script load has no error: not a fault of the page.
		if (event.error !== undefined && event.error !== null)
			watch.pageError(event.error, now());
	};
	const onRejection = (event: PromiseRejectionEvent) => {
		watch.pageError(event.reason, now());
	};

	const seenToasts = new WeakSet<Element>();
	const readToasts = () => {
		for (const toast of doc.querySelectorAll("[data-sonner-toast]")) {
			if (seenToasts.has(toast)) continue;
			seenToasts.add(toast);
			watch.toast(
				{
					type: toast.getAttribute("data-type") ?? "",
					text: (toast.textContent ?? "").slice(0, 300),
				},
				now(),
			);
		}
	};
	const toasts = new MutationObserver(readToasts);
	toasts.observe(doc.body, { childList: true, subtree: true });

	const timer = win.setInterval(() => {
		const at = now();
		watch.tick(at);
		const place = placeLook(doc, doc.location.pathname);
		if (place) watch.look("place", place.chatId, place.mismatched, at);
		const model = currentModelLook();
		if (model && model.chatId === openChatId(doc.location.pathname))
			watch.look("model", model.chatId, model.mismatched, at);
	}, TICK_MS);

	// The desktop app's own checks (a route that ran but is said to be unavailable).
	const stopAppEvents = desktopBridge()?.onAppEvent?.((name) => {
		const failure = appEventQuietFailure(name);
		if (failure)
			(options.report ?? ((input) => reportQuietFailure(input)))(failure);
	});
	win.addEventListener("click", onClick, true);
	win.addEventListener("keydown", onKey, true);
	win.addEventListener("change", onChange, true);
	win.addEventListener("error", onError);
	win.addEventListener("unhandledrejection", onRejection);
	return () => {
		stopAppEvents?.();
		win.clearInterval(timer);
		toasts.disconnect();
		win.removeEventListener("click", onClick, true);
		win.removeEventListener("keydown", onKey, true);
		win.removeEventListener("change", onChange, true);
		win.removeEventListener("error", onError);
		win.removeEventListener("unhandledrejection", onRejection);
	};
}
