/**
 * The crash and error diagnostics event: one shape and one scrubber, used by
 * the desktop app (before anything leaves the computer) and by the ingest
 * Worker (which refuses anything outside the same allowlist).
 *
 * Content-free by construction. The event is built from an allowlist of
 * fields; there is no field that can hold a message, a URL, a request body, an
 * environment value or file contents. Free text that does get in (an error
 * class, a function name, a file path) is cut down to a strict character set
 * and our own bundle's paths. docs/diagnostics.md lists every field.
 */
import { z } from "zod";
import { FOLDER_CHECK_OUTCOMES, FOLDER_LOOK_CODES } from "./folder-access";
import {
	DIAGNOSTIC_CHAT_KINDS,
	DIAGNOSTIC_UI_ACTIONS,
} from "./renderer-report";

export const DIAGNOSTIC_SURFACES = [
	"desktop-main",
	"desktop-renderer",
	"desktop-runner",
	"web-worker",
	"edge",
	/** Reserved: the ingest accepts it, nothing reports it yet. */
	"web-browser",
] as const;
export type DiagnosticSurface = (typeof DIAGNOSTIC_SURFACES)[number];

export const DIAGNOSTIC_EVENT_TYPES = [
	"error",
	"crash",
	"child-process-gone",
	"update-failed",
	"runner-failed",
	/** A chat is selected and neither its transcript nor its composer shows (the page's own check). */
	"chat-blank",
] as const;
export type DiagnosticEventType = (typeof DIAGNOSTIC_EVENT_TYPES)[number];

/** One event, at most this many bytes as JSON (the Worker refuses more). */
export const DIAGNOSTIC_EVENT_MAX_BYTES = 8 * 1024;
/** Events in one ingest request. */
export const DIAGNOSTIC_BATCH_MAX_EVENTS = 10;
/** One ingest request body, at most this many bytes. */
export const DIAGNOSTIC_BATCH_MAX_BYTES = 40 * 1024;
export const DIAGNOSTIC_MAX_FRAMES = 8;
/** Server-side events carry this install id: nothing user-derived. */
export const SERVER_INSTALL_ID = "00000000-0000-4000-8000-000000000000";

/** Electron's reasons for a gone process, plus ours for runner and update failures. */
export const DIAGNOSTIC_REASONS = [
	"abnormal-exit",
	"killed",
	"crashed",
	"oom",
	"launch-failed",
	"integrity-failure",
	"memory-eviction",
	"exit",
	"timeout",
	"rollback",
	"other",
] as const;
export const DIAGNOSTIC_PROCESS_TYPES = [
	"gpu",
	"utility",
	"renderer",
	"zygote",
	"sandbox-helper",
	"browser",
	"unknown",
] as const;

const token = (max: number) =>
	z.string().regex(new RegExp(`^[A-Za-z0-9._+-]{1,${max}}$`));
/**
 * An error class: "Error", "NonError", or a name ending in Error or Exception
 * (TypeError, AbortError, our own). A key, token or sentence that was put in
 * `name` does not look like one and is replaced by "Error".
 */
export const errorClassName = z
	.string()
	.regex(/^(?:Error|NonError|[A-Z][A-Za-z0-9]{0,38}(?:Error|Exception))$/);
const functionName = z.string().regex(/^[A-Za-z_$][A-Za-z0-9_$.<>]{0,60}$/);
/** A path inside our own bundle: relative, no "..", a short safe alphabet. */
const bundleFile = z
	.string()
	.regex(/^(?!.*\.\.)[A-Za-z0-9_.@/-]{1,120}$/)
	.refine((file) => !file.startsWith("/"));
const route = z.string().regex(/^[A-Za-z0-9_/:.$-]{0,80}$/);

const frame = z.strictObject({
	file: bundleFile,
	line: z.number().int().min(0).max(10_000_000).optional(),
	col: z.number().int().min(0).max(10_000_000).optional(),
	fn: functionName.optional(),
});
export type DiagnosticFrame = z.infer<typeof frame>;

const folderCode = z.enum(FOLDER_LOOK_CODES).optional();
/** A project folder that did not open at the first look: codes from fixed lists, never the folder. */
const folderCheck = z.strictObject({
	outcome: z.enum(FOLDER_CHECK_OUTCOMES),
	probe: folderCode,
	look: folderCode,
	retry: folderCode,
	git: folderCode,
	openedBefore: z.boolean(),
	ms: z.number().int().min(0).max(10_000_000),
});

export const diagnosticEvent = z.strictObject({
	v: z.literal(1),
	surface: z.enum(DIAGNOSTIC_SURFACES),
	type: z.enum(DIAGNOSTIC_EVENT_TYPES),
	/** The app version (desktop) or build id (Workers). */
	appVersion: token(40),
	os: z.strictObject({
		family: z.enum(["darwin", "win32", "linux", "other"]),
		version: token(32).optional(),
	}),
	arch: z.enum(["x64", "arm64", "ia32", "arm", "other"]),
	errorClass: errorClassName,
	frames: z.array(frame).max(DIAGNOSTIC_MAX_FRAMES),
	/** A route name with ids collapsed ("/api/projects/:x"). */
	route: route.optional(),
	/** Electron's `reason` for a gone process ("oom", "crashed", "launch-failed"). */
	reason: z.enum(DIAGNOSTIC_REASONS).optional(),
	exitCode: z.number().int().min(-2_147_483_648).max(2_147_483_647).optional(),
	/** Electron's process type for child-process-gone ("GPU", "Utility"). */
	processType: z.enum(DIAGNOSTIC_PROCESS_TYPES).optional(),
	/** Where the chat lives ("imported", "local-only"), for a page's report. */
	chatKind: z.enum(DIAGNOSTIC_CHAT_KINDS).optional(),
	/** The last thing the person did in the chat view, by name ("queued-remove"). */
	action: z.enum(DIAGNOSTIC_UI_ACTIONS).optional(),
	folder: folderCheck.optional(),
	/** A random per-install id (never the account id or the computer's name). */
	installId: z
		.string()
		.regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
	/** Epoch milliseconds. */
	timestamp: z.number().int().min(0).max(8_640_000_000_000_000),
	/** How many times this happened since the last report (a count). */
	count: z.number().int().min(1).max(100_000),
});
export type DiagnosticEvent = z.infer<typeof diagnosticEvent>;

export const diagnosticBatch = z.strictObject({
	events: z.array(z.unknown()).min(1).max(DIAGNOSTIC_BATCH_MAX_EVENTS),
});

export function eventBytes(event: unknown) {
	return new TextEncoder().encode(JSON.stringify(event)).byteLength;
}

// ---- scrubbing -------------------------------------------------------------

/** Words of our own route tree that may stay in a route name; everything else becomes ":x". */
const ROUTE_WORDS = new Set([
	"api",
	"auth",
	"account",
	"agent",
	"agents",
	"blog",
	"desktop",
	"developers",
	"diagnostics",
	"github",
	"identity",
	"ingest",
	"internal",
	"local-import",
	"mcp",
	"minidump",
	"onboarding",
	"privacy",
	"projects",
	"terms",
	"thread",
	"token",
	"training",
	"version",
	"vm-edge",
	"workspaces",
	"admin",
	"issues",
	"turn",
	"cron",
]);

/** A route name without ids, search or hash: "/projects/ytimesy-28/x" -> "/projects/:x/:x". */
export function routeName(input: unknown): string | undefined {
	if (typeof input !== "string" || input === "") return undefined;
	let path = input;
	// A full URL: keep its path only.
	const schemeEnd = path.indexOf("://");
	if (schemeEnd > 0 && schemeEnd < 12) {
		const rest = path.slice(schemeEnd + 3);
		const slash = rest.indexOf("/");
		path = slash < 0 ? "/" : rest.slice(slash);
	}
	path = path.replace(/[?#].*$/, "");
	const segments = path
		.split("/")
		.filter(Boolean)
		.slice(0, 4)
		.map((segment) => (ROUTE_WORDS.has(segment) ? segment : ":x"));
	const name = `/${segments.join("/")}`;
	return route.safeParse(name).success ? name : undefined;
}

const HOME_PATTERNS = [
	/\/Users\/[^/\\\s)]+/g,
	/\/home\/[^/\\\s)]+/g,
	/[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s)]+/gi,
];
/** The home folder becomes "~" (a frame outside our bundle is dropped after). */
export function replaceHome(text: string) {
	let out = text;
	for (const pattern of HOME_PATTERNS) out = out.replace(pattern, "~");
	return out;
}

/** The desktop bundle's own files (packages/desktop/dist), by their path from `dist/`. */
const OWN_LOCAL_BUNDLES = new Set([
	"dist/main.cjs",
	"dist/preload.cjs",
	"dist/local-runner.cjs",
	"dist/local-worker.cjs",
	"dist/agent-sessions-worker.cjs",
]);

const OWN_MARKERS = [
	"app.asar/",
	"app.asar.unpacked/",
	"/dist/",
	"/src/",
	"/assets/",
];

/**
 * A stack frame's file, reduced to a path inside our bundle, or null when it
 * is outside it (node_modules, Node internals, another origin, any path that
 * is not ours).
 */
export function ownBundleFile(raw: string): string | null {
	let file = raw
		.trim()
		.replace(/^file:\/\//, "")
		.replaceAll("\\", "/");
	if (/^(?:node|electron|internal)[:/]/.test(file)) return null;
	const remote = /^https?:\/\/([^/]+)(\/[^?#]*)/.exec(file);
	if (remote) {
		const host = remote[1] ?? "";
		if (host !== "ytimesy.com" && !host.endsWith(".ytimesy.com")) return null;
		file = remote[2] ?? "";
	}
	file = file.replace(/[?#].*$/, "");
	if (file.includes("node_modules/")) return null;
	file = replaceHome(file);
	let reduced: string | null = null;
	let best = -1;
	for (const marker of OWN_MARKERS) {
		const at = file.lastIndexOf(marker);
		if (at < 0 || at < best) continue;
		// A file on the person's own disk is ours only inside the packaged app, or
		// as one of the desktop bundle's own files: a "src/" or "dist/" of a
		// project they work in must never survive as a frame.
		if (!remote && !marker.startsWith("app.asar")) {
			const name = file.slice(at + 1);
			if (!OWN_LOCAL_BUNDLES.has(name)) continue;
		}
		best = at;
		// app.asar/dist/main.cjs -> dist/main.cjs; /dist/main.cjs -> dist/main.cjs.
		reduced =
			marker.endsWith("asar/") || marker.includes("unpacked")
				? file.slice(at + marker.length)
				: file.slice(at + 1);
	}
	// A Worker's single root file ("/index.js", "file:///edge-executor.js").
	if (reduced === null && /^\/[A-Za-z0-9_.-]{1,60}\.(?:m?js|cjs)$/.test(file))
		reduced = file.slice(1);
	if (reduced === null) {
		// A bare bundle name ("index.js", "chunk/a.js") with no leading slash,
		// drive letter or home marker is ours; an absolute path is not.
		if (/^(?:[A-Za-z]:|\/|~)/.test(file)) return null;
		reduced = file;
	}
	reduced = reduced.replace(/^\/+/, "");
	return bundleFile.safeParse(reduced).success ? reduced : null;
}

const STACK_LINE = /^\s*at\s+(?:(.+?)\s+\()?(.+?):(\d+):(\d+)\)?\s*$/;

/** Our own frames from a stack's text; the message line and foreign frames never survive. */
export function scrubStack(stack: unknown): DiagnosticFrame[] {
	if (typeof stack !== "string") return [];
	const frames: DiagnosticFrame[] = [];
	for (const line of stack.slice(0, 20_000).split("\n")) {
		if (frames.length >= DIAGNOSTIC_MAX_FRAMES) break;
		const match = STACK_LINE.exec(line);
		if (!match) continue;
		const file = ownBundleFile(match[2] ?? "");
		if (!file) continue;
		const out: DiagnosticFrame = { file };
		const lineNo = Number(match[3]);
		const col = Number(match[4]);
		if (Number.isSafeInteger(lineNo)) out.line = lineNo;
		if (Number.isSafeInteger(col)) out.col = col;
		const fn = (match[1] ?? "").replace(/^(?:async|new)\s+/, "").trim();
		if (functionName.safeParse(fn).success) out.fn = fn;
		frames.push(out);
	}
	return frames;
}

/** Our own failures whose names do not end in Error: without this they all read "Error". */
const OWN_FAILURES = new Set([
	"DeviceWorkspaceFailure",
	"FolderAccessBlocked",
	"FolderAccessStopped",
	"FolderTooSlow",
	"FolderUnopened",
	"GitTimedOut",
	"LocalFolderRefused",
	"LocalLoginMissing",
]);

/** The error's class name only (never its message); "Error" when it is not a plain errorClassName. */
export function errorClassOf(error: unknown): string {
	let name: unknown;
	if (error instanceof Error) name = error.name;
	else if (error === null || error === undefined) name = "NonError";
	else if (typeof error === "object") {
		const candidate = (error as { name?: unknown }).name;
		name = typeof candidate === "string" ? candidate : "NonError";
	} else name = "NonError";
	if (typeof name === "string" && OWN_FAILURES.has(name)) return `${name}Error`;
	return errorClassName.safeParse(name).success ? (name as string) : "Error";
}

export type DiagnosticContext = {
	readonly surface: DiagnosticSurface;
	readonly appVersion: string;
	readonly platform?: string;
	readonly osVersion?: string;
	readonly arch?: string;
	readonly installId: string;
	readonly now?: number;
};

export type DiagnosticInput = {
	readonly type: DiagnosticEventType;
	readonly error?: unknown;
	/** A stack to read frames from, when there is no error object. */
	readonly stack?: string;
	readonly route?: string;
	readonly reason?: string;
	readonly exitCode?: number;
	readonly processType?: string;
	readonly errorClass?: string;
	readonly chatKind?: string;
	readonly action?: string;
	readonly folder?: unknown;
	readonly count?: number;
};

/** The class of an event that has no error object (a process that went away, a failed update). */
const TYPE_CLASS: Record<DiagnosticEventType, string> = {
	error: "NonError",
	crash: "CrashError",
	"child-process-gone": "ChildProcessGoneError",
	"update-failed": "UpdateFailedError",
	"runner-failed": "RunnerFailedError",
	"chat-blank": "ChatBlankError",
};

const OS_FAMILIES = {
	darwin: "darwin",
	win32: "win32",
	linux: "linux",
} as const;

/**
 * Builds an event from raw facts. Only allowlisted fields come out, and an
 * output that somehow fails the schema is replaced by a bare event, never sent
 * raw. Never throws.
 */
export function buildDiagnosticEvent(
	context: DiagnosticContext,
	input: DiagnosticInput,
): DiagnosticEvent {
	const safeToken = (value: unknown, max: number) =>
		typeof value === "string" && token(max).safeParse(value).success
			? value
			: undefined;
	try {
		const stack =
			input.stack ??
			(input.error instanceof Error ? input.error.stack : undefined);
		const frames = scrubStack(stack);
		// Electron stacks begin with "Name: message": the message is never read.
		const errorClass =
			input.errorClass && errorClassName.safeParse(input.errorClass).success
				? input.errorClass
				: input.error === undefined && input.stack === undefined
					? TYPE_CLASS[input.type]
					: errorClassOf(input.error);
		const draft: Record<string, unknown> = {
			v: 1,
			surface: context.surface,
			type: input.type,
			appVersion: safeToken(context.appVersion, 40) ?? "unknown",
			os: {
				family:
					OS_FAMILIES[context.platform as keyof typeof OS_FAMILIES] ?? "other",
				...(safeToken(context.osVersion, 32)
					? { version: safeToken(context.osVersion, 32) }
					: {}),
			},
			arch: ["x64", "arm64", "ia32", "arm"].includes(context.arch ?? "")
				? context.arch
				: "other",
			errorClass,
			frames,
			installId: context.installId,
			timestamp: Math.trunc(context.now ?? Date.now()),
			count: Math.min(100_000, Math.max(1, Math.trunc(input.count ?? 1))),
		};
		const routeValue = routeName(input.route);
		if (routeValue) draft.route = routeValue;
		if (input.reason !== undefined)
			draft.reason = (DIAGNOSTIC_REASONS as readonly string[]).includes(
				input.reason,
			)
				? input.reason
				: "other";
		if (typeof input.exitCode === "number" && Number.isInteger(input.exitCode))
			draft.exitCode = input.exitCode;
		if (input.processType !== undefined) {
			const type = String(input.processType).toLowerCase().replaceAll(" ", "-");
			draft.processType = (
				DIAGNOSTIC_PROCESS_TYPES as readonly string[]
			).includes(type)
				? type
				: "unknown";
		}
		// Words from fixed lists only; anything else is left out.
		if (
			(DIAGNOSTIC_CHAT_KINDS as readonly string[]).includes(
				input.chatKind ?? "",
			)
		)
			draft.chatKind = input.chatKind;
		if (
			(DIAGNOSTIC_UI_ACTIONS as readonly string[]).includes(input.action ?? "")
		)
			draft.action = input.action;
		const folder = folderCheck.safeParse(input.folder);
		if (folder.success) draft.folder = folder.data;
		const parsed = diagnosticEvent.safeParse(draft);
		if (parsed.success && eventBytes(parsed.data) <= DIAGNOSTIC_EVENT_MAX_BYTES)
			return parsed.data;
	} catch {
		// Fall through to the bare event.
	}
	return {
		v: 1,
		surface: context.surface,
		type: input.type,
		appVersion: "unknown",
		os: { family: "other" },
		arch: "other",
		errorClass: "Error",
		frames: [],
		installId: diagnosticEvent.shape.installId.safeParse(context.installId)
			.success
			? context.installId
			: SERVER_INSTALL_ID,
		timestamp: Date.now(),
		count: 1,
	};
}

// ---- fingerprint -----------------------------------------------------------

/** The major version number out of "desktop-1.4.2" or "1.4.2" (0 when there is none, e.g. a build hash). */
export function majorVersion(appVersion: string) {
	const match = /^(?:desktop-)?v?(\d{1,6})(?:[.+-]|$)/.exec(appVersion);
	return match?.[1] ?? "0";
}

async function sha256Hex(text: string) {
	const bytes = new TextEncoder().encode(text);
	const digest = await crypto.subtle.digest("SHA-256", bytes);
	return [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

/**
 * hash(error class + top 3 own frames + surface + major version). A frame
 * counts by file and function name; a frame with no name (minified) counts by
 * file and line. With no frames at all, the reason and process type stand in.
 */
export async function fingerprintOf(event: DiagnosticEvent) {
	const top = event.frames
		.slice(0, 3)
		.map((entry) =>
			entry.fn
				? `${entry.file}:${entry.fn}`
				: `${entry.file}:${entry.line ?? 0}`,
		);
	const parts = [
		event.errorClass,
		...top,
		...(top.length === 0
			? [
					event.type,
					event.reason ?? "",
					event.processType ?? "",
					// A blank chat counts per chat kind and action (older events have neither: unchanged).
					...(event.chatKind ? [event.chatKind] : []),
					...(event.action ? [event.action] : []),
				]
			: []),
		event.surface,
		majorVersion(event.appVersion),
	];
	return (await sha256Hex(parts.join("|"))).slice(0, 24);
}

/** Validates an incoming event: the allowlist, the size cap. */
export function parseDiagnosticEvent(
	input: unknown,
):
	| { ok: true; event: DiagnosticEvent }
	| { ok: false; reason: "too-large" | "invalid" } {
	if (eventBytes(input) > DIAGNOSTIC_EVENT_MAX_BYTES)
		return { ok: false, reason: "too-large" };
	const parsed = diagnosticEvent.safeParse(input);
	return parsed.success
		? { ok: true, event: parsed.data }
		: { ok: false, reason: "invalid" };
}
