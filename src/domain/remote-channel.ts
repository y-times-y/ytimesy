import { z } from "zod";

/**
 * The web's one typed channel to the app on a computer, for one chat that
 * lives there: the right panel's Files, Diff, Terminal and Browser, the same
 * panels the app shows on that computer. It rides the computer's DeviceHub
 * like a live read (src/domain/device-hub-protocol.ts): the web Worker checks
 * who asks, seals the request to the computer's key and signs an envelope;
 * the computer checks everything again, decides by the browser's scopes, and
 * answers from its own disk. The hub sees an op name and sizes, never a path,
 * a file or a keystroke.
 *
 * A request is `{v, call}`. `call.m` names what is asked; everything else is
 * bounded here, and nothing names a path outside the chat's own worktree.
 */

export const CHANNEL_VERSION = 1;

/**
 * The hub ops the channel uses (lowercase letters only: the envelope's op):
 * `channel` for a call with one answer, `watch` for a live stream (a
 * terminal's output, the browser's frames), `input` for the small, frequent
 * writes into one (keystrokes, clicks), which have their own lane at the hub.
 * An app from before the channel answers each with `bad-request` at once
 * (an op it does not know), which the web reads as "update the app".
 */
export const CHANNEL_OPS = ["channel", "watch", "input"] as const;
export type ChannelOp = (typeof CHANNEL_OPS)[number];

/** What a browser may do on a computer, granted per browser on that computer. */
export const REMOTE_SCOPES = [
	"read",
	"chat",
	"edit",
	"terminal",
	"browser",
] as const;
export type RemoteScope = (typeof REMOTE_SCOPES)[number];

/** A newly allowed browser: read chats, files and diffs, and send, start and stop (the Allow of before). */
export const DEFAULT_SCOPES: readonly RemoteScope[] = ["read", "chat"];

/** Never on by default: each is granted on the computer, one by one. */
export function isRiskyScope(scope: RemoteScope) {
	return scope === "edit" || scope === "terminal" || scope === "browser";
}

/** Short names for the computer's dialog and Settings. */
export const SCOPE_LABEL: Record<RemoteScope, string> = {
	read: "Read",
	chat: "Chat",
	edit: "Edit files",
	terminal: "Terminal",
	browser: "Control browser",
};

/** A saved list as the computer keeps it: known scopes once each, Read always (an old record has none: the default). */
export function normalizeScopes(value: unknown): RemoteScope[] {
	if (!Array.isArray(value)) return [...DEFAULT_SCOPES];
	const wanted = new Set(
		value.filter((scope): scope is RemoteScope =>
			(REMOTE_SCOPES as readonly string[]).includes(scope as string),
		),
	);
	wanted.add("read");
	return REMOTE_SCOPES.filter((scope) => wanted.has(scope));
}

/** The largest file the browser reads (the app's own Files limit). */
export const CHANNEL_READ_MAX_BYTES = 512 * 1024;
/** The longest text a save carries; the sealed request is capped in bytes too. */
export const CHANNEL_WRITE_MAX_CHARS = 200_000;
/** A sealed request's plaintext (JSON, UTF-8): under the hub's 300 000 base64 characters. */
export const CHANNEL_SEALED_MAX_BYTES = 200_000;

/** One keystroke burst or a paste. */
export const CHANNEL_INPUT_MAX_CHARS = 64 * 1024;
const terminalCols = z.number().int().min(1).max(500);
const terminalRows = z.number().int().min(1).max(200);

const relativePath = z
	.string()
	.min(1)
	.max(1024)
	.refine((value) => !value.includes("\0"));

/** Input events sent together (what was done while the last send was on its way). */
export const BROWSER_INPUT_MAX_EVENTS = 100;
/** A point on the page, in its CSS pixels (the frame says the page's size). */
const pagePoint = z.number().finite().min(0).max(20_000);
const scrollDelta = z.number().finite().min(-20_000).max(20_000);
/**
 * What a person does on the watched page: a click, a wheel turn, a key the
 * page should see as a key (Enter, Backspace, arrows), or typed text.
 */
export const browserInputEvent = z.discriminatedUnion("type", [
	z.object({ type: z.literal("click"), x: pagePoint, y: pagePoint }).strict(),
	z
		.object({
			type: z.literal("scroll"),
			x: pagePoint,
			y: pagePoint,
			dx: scrollDelta,
			dy: scrollDelta,
		})
		.strict(),
	z
		.object({
			type: z.literal("key"),
			key: z.string().min(1).max(32),
			shift: z.boolean().optional(),
			ctrl: z.boolean().optional(),
			alt: z.boolean().optional(),
			meta: z.boolean().optional(),
		})
		.strict(),
	z
		.object({ type: z.literal("text"), text: z.string().min(1).max(4096) })
		.strict(),
]);
export type BrowserInputEvent = z.infer<typeof browserInputEvent>;

const saveBase = z.union([
	z.object({ version: z.string().min(1).max(128) }).strict(),
	z.object({ overwrite: z.literal(true) }).strict(),
]);

export const channelCall = z.discriminatedUnion("m", [
	/** What this app serves (the web's check for an app from before the channel). */
	z.object({ m: z.literal("hello") }).strict(),
	/** The chat's worktree files, as repo-relative paths. */
	z.object({ m: z.literal("files.list") }).strict(),
	z.object({ m: z.literal("files.read"), path: relativePath }).strict(),
	z
		.object({
			m: z.literal("files.write"),
			path: relativePath,
			text: z.string().max(CHANNEL_WRITE_MAX_CHARS),
			base: saveBase,
		})
		.strict(),
	/** What the worktree changed since its last commit, one entry per file with its patch. */
	z.object({ m: z.literal("diff") }).strict(),
	/**
	 * A shell on the computer in the chat's folder: opened (or attached) and
	 * streamed. `from` is the output offset the page already has (a stream
	 * that ended and is opened again), so nothing is shown twice.
	 */
	z
		.object({
			m: z.literal("terminal.open"),
			cols: terminalCols,
			rows: terminalRows,
			from: z.number().int().min(0).optional(),
		})
		.strict(),
	z
		.object({
			m: z.literal("terminal.input"),
			data: z.string().min(1).max(CHANNEL_INPUT_MAX_CHARS),
		})
		.strict(),
	z
		.object({
			m: z.literal("terminal.resize"),
			cols: terminalCols,
			rows: terminalRows,
		})
		.strict(),
	z.object({ m: z.literal("terminal.close") }).strict(),
	/**
	 * The chat's page in the app's built-in browser, watched: a picture of it
	 * each time it changes. Taking it over (`control`), clicking and typing in
	 * it (`input`) and going to an address (`navigate`) need Control browser.
	 */
	z.object({ m: z.literal("browser.watch") }).strict(),
	z.object({ m: z.literal("browser.control"), on: z.boolean() }).strict(),
	z
		.object({
			m: z.literal("browser.input"),
			events: z.array(browserInputEvent).min(1).max(BROWSER_INPUT_MAX_EVENTS),
		})
		.strict(),
	z
		.object({
			m: z.literal("browser.navigate"),
			url: z.string().min(1).max(2048),
		})
		.strict(),
]);
export type ChannelCall = z.infer<typeof channelCall>;
export type ChannelMethod = ChannelCall["m"];

export const channelRequest = z
	.object({ v: z.literal(CHANNEL_VERSION), call: channelCall })
	.strict();
export type ChannelRequest = z.infer<typeof channelRequest>;

/** A request from its JSON (text or parsed), or null when it is not one this version knows. */
export function parseChannelRequest(value: unknown): ChannelRequest | null {
	let parsed = value;
	if (typeof value === "string") {
		try {
			parsed = JSON.parse(value);
		} catch {
			return null;
		}
	}
	const result = channelRequest.safeParse(parsed);
	return result.success ? result.data : null;
}

/** The scope a call needs on the computer. */
export function scopeOf(call: ChannelCall): RemoteScope {
	switch (call.m) {
		case "files.write":
			return "edit";
		case "terminal.open":
		case "terminal.input":
		case "terminal.resize":
		case "terminal.close":
			return "terminal";
		case "browser.control":
		case "browser.input":
		case "browser.navigate":
			return "browser";
		default:
			return "read";
	}
}

/** The hub op a call travels on. */
export function channelOpOf(call: ChannelCall): ChannelOp {
	switch (call.m) {
		case "terminal.open":
		case "browser.watch":
			return "watch";
		case "terminal.input":
		case "terminal.resize":
		case "browser.input":
			return "input";
		default:
			return "channel";
	}
}

/** What a terminal stream carries, line by line. */
export type TerminalLine =
	/** Output from `at` (the offset of its first character in the shell's output). */
	| { readonly kind: "data"; readonly at: number; readonly data: string }
	/** The page's offset was gone from the computer's memory: what follows starts over. */
	| { readonly kind: "reset" }
	| { readonly kind: "exit"; readonly code: number | null }
	/** Keeps a quiet stream open. */
	| { readonly kind: "ping" };

/** What a watch of the built-in browser carries, line by line. */
export type BrowserLine =
	/** A picture of the page, sent when it changed; `at` is when it was taken (the computer's clock). */
	| {
			readonly kind: "frame";
			readonly at: number;
			readonly mime: "image/jpeg";
			/** Base64. */
			readonly data: string;
			/** The page's size in CSS pixels (where a click lands). */
			readonly width: number;
			readonly height: number;
			readonly url: string;
			readonly title: string;
	  }
	/** The chat has no page open in the built-in browser. */
	| { readonly kind: "empty" }
	| { readonly kind: "ping" };

/** What a computer answers `hello` with. */
export type ChannelHello = {
	readonly v: number;
	readonly calls: readonly ChannelMethod[];
	/** What this browser holds on that computer now. */
	readonly scopes: readonly RemoteScope[];
};

/**
 * Why a channel call failed, as the page reads it (the stream's error code).
 * `old-app` is the web's own name for an app from before the channel.
 */
export const CHANNEL_MESSAGES: Record<string, string> = {
	"old-app": "Update ytimesy on your computer to use this here.",
	"scope-edit": "Allow Edit files for this browser on your computer.",
	"scope-terminal": "Allow Terminal for this browser on your computer.",
	"scope-browser": "Allow Control browser for this browser on your computer.",
	denied: "Your computer did not allow this browser.",
	revoked: "Your computer stopped this browser's access.",
	"computer-off": "Your computer is off.",
	"reads-off": "Other devices are turned off on your computer.",
	"no-key": "Your computer is not ready yet.",
	"too-large": "That is too large to send.",
	"rate-limited": "Too many requests. Try again in a moment.",
	"no-folder": "This chat has no folder on your computer yet.",
	"not-found": "That is not on your computer.",
	"bad-input": "Your computer could not do that.",
	unavailable: "Your computer is not reachable here yet.",
};

/** The error code a computer answers when a browser lacks a scope. */
export function scopeRefusal(scope: RemoteScope) {
	return `scope-${scope}`;
}
