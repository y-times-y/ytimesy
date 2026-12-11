/**
 * A problem the app page (the renderer) reports through the desktop app's
 * diagnostics (docs/diagnostics.md): a caught render error, a window `error`
 * or `unhandledrejection`, or a blank chat. No schema library here: the page
 * imports this file, and the event itself is built and scrubbed in the main
 * process (diagnostics-event.ts).
 *
 * Content-free by construction: an error class, the stack's own frame lines
 * (never its message line), the route's path, and two words from fixed lists.
 * There is no field for a message, chat text, a file path or an id.
 */

/** Where a chat lives, as the page knows it. */
export const DIAGNOSTIC_CHAT_KINDS = [
	"cloud",
	"local-first",
	"local-only",
	"imported",
	"unknown",
] as const;
export type DiagnosticChatKind = (typeof DIAGNOSTIC_CHAT_KINDS)[number];

/** The last thing the person did in the chat view, by name only. */
export const DIAGNOSTIC_UI_ACTIONS = [
	"none",
	"open-chat",
	"new-chat",
	"send",
	"stop",
	"queued-remove",
	"queued-edit",
	"queued-send",
	"reload-chat",
] as const;
export type DiagnosticUiAction = (typeof DIAGNOSTIC_UI_ACTIONS)[number];

export const RENDERER_REPORT_TYPES = ["error", "chat-blank"] as const;

/** What the page hands the app. Every field is checked again in the main process. */
export type RendererReport = {
	readonly type: (typeof RENDERER_REPORT_TYPES)[number];
	readonly errorClass?: string;
	/** Frame lines only (`frameLines`). */
	readonly stack?: string;
	/** `location.pathname`: reduced to a route name with ids collapsed before it is stored. */
	readonly route?: string;
	readonly chatKind?: DiagnosticChatKind;
	readonly action?: DiagnosticUiAction;
};

const MAX_STACK = 8_000;
const MAX_FRAME_LINES = 24;

/**
 * A stack's frame lines only. A stack begins with "Name: message", and a
 * message can run over several lines and hold anything (chat text included):
 * only lines that are a frame ("at fn (file:line:col)") are kept.
 */
export function frameLines(stack: unknown): string {
	if (typeof stack !== "string") return "";
	return stack
		.slice(0, 40_000)
		.split("\n")
		.filter((line) => /^\s*at\s.+:\d+:\d+\)?\s*$/.test(line))
		.slice(0, MAX_FRAME_LINES)
		.join("\n")
		.slice(0, MAX_STACK);
}

/** The error's class name, when it looks like one ("TypeError"); never its message. */
export function errorClassName(error: unknown): string {
	const name =
		error && typeof error === "object"
			? (error as { name?: unknown }).name
			: undefined;
	return typeof name === "string" &&
		/^(?:Error|[A-Z][A-Za-z0-9]{0,38}(?:Error|Exception))$/.test(name)
		? name
		: error instanceof Error
			? "Error"
			: "NonError";
}

/** The page's report for a thrown value. */
export function rendererErrorReport(
	error: unknown,
	route: string | undefined,
	action: DiagnosticUiAction,
): RendererReport {
	const stack = frameLines(
		error && typeof error === "object"
			? (error as { stack?: unknown }).stack
			: undefined,
	);
	return {
		type: "error",
		errorClass: errorClassName(error),
		...(stack ? { stack } : {}),
		...(route ? { route } : {}),
		action,
	};
}

const oneOf = <T extends string>(list: readonly T[], value: unknown) =>
	typeof value === "string" && (list as readonly string[]).includes(value)
		? (value as T)
		: undefined;

/**
 * A report as it arrived over the app's bridge, reduced to what the event
 * builder takes, or null when it is not one. The page is not trusted: types
 * and words come from the fixed lists, the stack is cut to frame lines again,
 * and nothing else is read.
 */
export function parseRendererReport(value: unknown): {
	readonly type: (typeof RENDERER_REPORT_TYPES)[number];
	readonly errorClass?: string;
	readonly stack?: string;
	readonly route?: string;
	readonly chatKind?: DiagnosticChatKind;
	readonly action?: DiagnosticUiAction;
} | null {
	if (!value || typeof value !== "object") return null;
	const raw = value as Record<string, unknown>;
	const type = oneOf(RENDERER_REPORT_TYPES, raw.type);
	if (!type) return null;
	const stack = type === "error" ? frameLines(raw.stack) : "";
	const chatKind = oneOf(DIAGNOSTIC_CHAT_KINDS, raw.chatKind);
	const action = oneOf(DIAGNOSTIC_UI_ACTIONS, raw.action);
	return {
		type,
		...(type === "error" && typeof raw.errorClass === "string"
			? { errorClass: raw.errorClass.slice(0, 60) }
			: {}),
		...(stack ? { stack } : {}),
		...(typeof raw.route === "string"
			? { route: raw.route.slice(0, 300) }
			: {}),
		...(chatKind ? { chatKind } : {}),
		...(action ? { action } : {}),
	};
}

/** At most `limit` reports per `windowMs`: a page that throws in a loop cannot fill the log or the queue. */
export function createReportLimiter(limit = 20, windowMs = 60_000) {
	let windowStart = 0;
	let count = 0;
	return (now: number) => {
		if (now - windowStart >= windowMs) {
			windowStart = now;
			count = 0;
		}
		count += 1;
		return count <= limit;
	};
}
