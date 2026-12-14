import { z } from "zod";
import { errorClassOf, routeName } from "./diagnostics-event";

/**
 * Quiet failures (docs/quiet-failures.md): a person's action that had no
 * effect, reported by the page so nobody has to find it by hand. One small
 * event per failure, built here and checked again by the server with the same
 * schema: a fixed kind, the control that was used (by name), the build, web or
 * desktop and its version, and the route with every id collapsed. Never a
 * message, a file path, a chat title, an id or anything a person typed.
 */

export const QUIET_FAILURE_KINDS = [
	/** A control was used and its effect was not seen in time. */
	"no-effect",
	/** A send showed in the chat but its chat or computer never took it. */
	"send-undelivered",
	/** The chat shows a model or place other than the one its server or computer holds. */
	"state-mismatch",
	"error-toast",
	/** An uncaught error after the page loaded. */
	"page-error",
	// The desktop app's own processes (relayed by the page, so the same consent applies):
	/** The main process: an uncaught exception, an unhandled rejection, a native child process gone. */
	"main-error",
	/** The page's renderer process died (field: Electron's reason). */
	"renderer-gone",
	/** The local runner (the worker that runs chats on this computer) failed, stopped, or left a rejection unhandled. */
	"worker-error",
	/** A turn on this computer ended in an error. */
	"turn-failed",
	/** A tool call of a turn on this computer failed (control: the tool; field: the reason). */
	"tool-failed",
] as const;
export type QuietFailureKind = (typeof QUIET_FAILURE_KINDS)[number];

/** The controls watched, by name; "none" when nothing was used just before. */
export const QUIET_CONTROLS = [
	"model-pick",
	"place-toggle",
	"archive",
	"rename",
	"send",
	"stop",
	"new-chat",
	"attach",
	"none",
] as const;
export type QuietControl = (typeof QUIET_CONTROLS)[number];

/** A failed tool call's tool (tool-failed), from a fixed list. */
export const QUIET_TOOL_CONTROLS = [
	"tool:command",
	"tool:file-change",
	"tool:mcp",
	"tool:bash",
	"tool:run_code",
	"tool:agent",
	"tool:agent_send",
	"tool:read",
	"tool:write",
	"tool:edit",
	"tool:grep",
	"tool:glob",
	"tool:ls",
	"tool:web_fetch",
	"tool:web_search",
	"tool:view_image",
	"tool:ask_user",
	"tool:memory",
	"tool:plan",
	"tool:wait",
	"tool:browser",
	"tool:computer",
	"tool:other",
] as const;
export type QuietToolControl = (typeof QUIET_TOOL_CONTROLS)[number];
/** What an event may name as attempted: a page control or a tool. */
export const QUIET_ATTEMPTS = [
	...QUIET_CONTROLS,
	...QUIET_TOOL_CONTROLS,
] as const;
export type QuietAttempt = (typeof QUIET_ATTEMPTS)[number];

export const QUIET_MISMATCH_FIELDS = ["model", "place"] as const;
export type QuietMismatchField = (typeof QUIET_MISMATCH_FIELDS)[number];

/**
 * Typed reasons, kept in the event's `field` (the same column as a mismatch's
 * field): why a process or tool failed, from fixed lists only.
 */
export const QUIET_PROCESS_REASONS = [
	"uncaught-exception",
	"unhandled-rejection",
	"child-process-gone",
	"worker-error",
	"worker-exit",
] as const;
/** Electron's render-process-gone reasons (anything else is "abnormal-exit"). */
export const QUIET_RENDERER_REASONS = [
	"crashed",
	"oom",
	"killed",
	"abnormal-exit",
	"launch-failed",
	"integrity-failure",
	"memory-eviction",
] as const;
export const QUIET_TOOL_REASONS = [
	"timeout",
	"aborted",
	"denied",
	"not-found",
	"permission",
	"network",
	"invalid-input",
	/** A command that ran and exited non-zero (a failing test): the agent's work, not the app's error. */
	"exit-nonzero",
	"error",
] as const;
export type QuietToolReason = (typeof QUIET_TOOL_REASONS)[number];
export const QUIET_FIELDS = [
	...QUIET_MISMATCH_FIELDS,
	...QUIET_PROCESS_REASONS,
	...QUIET_RENDERER_REASONS,
	...QUIET_TOOL_REASONS,
] as const;
export type QuietField = (typeof QUIET_FIELDS)[number];

/** The desktop app's processes: an event of one names it instead of a page route. */
export const QUIET_PROCESSES = ["main", "renderer", "runner"] as const;
export type QuietProcess = (typeof QUIET_PROCESSES)[number];

export const QUIET_CLIENTS = ["web", "desktop"] as const;
export type QuietClient = (typeof QUIET_CLIENTS)[number];

const word = (max: number) =>
	z.string().regex(new RegExp(`^[A-Za-z0-9._+-]{1,${max}}$`));

export const quietFailureEventSchema = z.strictObject({
	kind: z.enum(QUIET_FAILURE_KINDS),
	control: z.enum(QUIET_ATTEMPTS),
	field: z.enum(QUIET_FIELDS).optional(),
	errorClass: z
		.string()
		.regex(/^(?:Error|NonError|[A-Z][A-Za-z0-9]{0,38}(?:Error|Exception))$/)
		.optional(),
	build: word(64),
	client: z.enum(QUIET_CLIENTS),
	clientVersion: word(32).optional(),
	routeKind: z.string().regex(/^[A-Za-z0-9_/:.$-]{1,80}$/),
});
export type QuietFailureEvent = z.infer<typeof quietFailureEventSchema>;

export type QuietFailureInput = {
	readonly kind: QuietFailureKind;
	readonly control?: QuietAttempt;
	/** A mismatch's field, or a typed reason (QUIET_FIELDS). */
	readonly field?: QuietField;
	/** A thrown value: only its class name is kept. */
	readonly error?: unknown;
	/** One of the desktop app's own processes, not the page: its name stands for the route. */
	readonly process?: QuietProcess;
};

export type QuietFailureContext = {
	readonly build: string;
	readonly client: QuietClient;
	/** The desktop app's version (none on the web). */
	readonly clientVersion?: string;
	/** The page's path: reduced to a route kind ("/thread/:x"). */
	readonly path: string;
};

const listed = <T extends string>(list: readonly T[], value: unknown) =>
	list.includes(value as T) ? (value as T) : undefined;

/** The event for one failure: words outside the lists are left out, ids and text never kept. */
export function quietFailureEvent(
	input: QuietFailureInput,
	context: QuietFailureContext,
): QuietFailureEvent {
	const kind = listed(QUIET_FAILURE_KINDS, input.kind);
	if (!kind) throw new Error("Unknown quiet failure kind.");
	const field = listed(QUIET_FIELDS, input.field);
	const process = listed(QUIET_PROCESSES, input.process);
	const version = word(32).safeParse(context.clientVersion);
	const build = word(64).safeParse(context.build);
	const event: QuietFailureEvent = {
		kind,
		control: listed(QUIET_ATTEMPTS, input.control) ?? "none",
		...(field ? { field } : {}),
		...("error" in input ? { errorClass: errorClassOf(input.error) } : {}),
		build: build.success ? build.data : "unknown",
		client: listed(QUIET_CLIENTS, context.client) ?? "web",
		...(version.success ? { clientVersion: version.data } : {}),
		routeKind: process
			? `desktop:${process}`
			: (routeName(context.path) ?? "/"),
	};
	return quietFailureEventSchema.parse(event);
}

/** Dynamic tools named in the list as they are; families by their prefix; anything else is "other". */
const NAMED_TOOLS = new Set<string>(
	QUIET_TOOL_CONTROLS.map((control) => control.slice("tool:".length)),
);

/**
 * The fixed name of a tool item's tool (a session item of a turn), or null
 * when the item is not a tool call. A plugin's or MCP server's own tool name
 * never leaves: it is "tool:mcp" or "tool:other".
 */
export function quietToolControl(item: {
	readonly kind: string;
	readonly tool?: string;
}): QuietToolControl | null {
	switch (item.kind) {
		case "commandExecution":
			return "tool:command";
		case "fileChange":
			return "tool:file-change";
		case "mcpToolCall":
			return "tool:mcp";
		case "dynamicToolCall": {
			const tool = item.tool ?? "";
			if (tool.startsWith("browser")) return "tool:browser";
			if (tool.startsWith("computer")) return "tool:computer";
			if (
				NAMED_TOOLS.has(tool) &&
				!["command", "file-change", "mcp", "other"].includes(tool)
			)
				return `tool:${tool}` as QuietToolControl;
			return "tool:other";
		}
		default:
			return null;
	}
}

const TOOL_REASON_RULES: readonly (readonly [QuietToolReason, RegExp])[] = [
	["timeout", /timed? ?out|timeout|deadline exceeded/i],
	["denied", /declined|denied by|not approved|refused by the person/i],
	["aborted", /\babort|cancell?ed|interrupted/i],
	["permission", /EACCES|EPERM|permission denied|operation not permitted/i],
	["not-found", /ENOENT|no such file|not found|does not exist/i],
	[
		"network",
		/ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|fetch failed|socket hang up|network/i,
	],
	[
		"invalid-input",
		/invalid|must be|received undefined|expected .* (?:got|received)|is not a function|cannot read propert/i,
	],
];

/**
 * Why a tool call failed, as a code from a fixed list: read from its output
 * here, on this computer. The output itself never leaves.
 */
export function quietToolReason(
	output: string | null | undefined,
	facts: { readonly exitCode?: number | null } = {},
): QuietToolReason {
	if (typeof facts.exitCode === "number" && facts.exitCode !== 0)
		return "exit-nonzero";
	const text = (output ?? "").slice(0, 4_000);
	if (/^\s*exit(?:ed)? (?:code|status):? ?[1-9]/i.test(text))
		return "exit-nonzero";
	for (const [reason, rule] of TOOL_REASON_RULES)
		if (rule.test(text)) return reason;
	return "error";
}

/** The server's check: the event exactly as the schema allows, else null. */
export function parseQuietFailureEvent(
	value: unknown,
): QuietFailureEvent | null {
	const parsed = quietFailureEventSchema.safeParse(value);
	return parsed.success ? parsed.data : null;
}

const FAILURE_WORDS =
	/could not|couldn't|failed|went wrong|\berror\b|try again/i;

/** A toast that tells of a failure: the error type, or failure words (read on the page only). */
export function looksLikeErrorToast(toast: {
	readonly type: string;
	readonly text: string;
}) {
	if (toast.type === "error") return true;
	if (toast.type === "success") return false;
	return FAILURE_WORDS.test(toast.text);
}

/**
 * The composer shows another model than the one the chat holds (its server
 * or computer view names it), and nothing the person did explains it: no
 * pick of theirs waiting for the next send, no turn running.
 */
export function modelMismatch(input: {
	/** The model the composer shows. */
	readonly shown: string;
	/** The chat's own model as its view names it (chatOwnModelId; "" when none applies). */
	readonly held: string;
	/** The person's pick in this page not yet sent ("" when none). */
	readonly pickedInPage: string;
	readonly busy: boolean;
}) {
	if (input.busy || !input.shown || !input.held) return false;
	if (input.shown === input.held) return false;
	return !input.pickedInPage || input.pickedInPage === input.held;
}

export type QuietFailureSummaryRow = {
	readonly kind: string;
	readonly control: string;
	readonly field: string | null;
	readonly client: string;
	readonly build: string;
	readonly n: number;
	readonly reporters: number;
};

const cell = (value: string) => value.replace(/[|\n\r]/g, " ").slice(0, 64);

/** The summary's table (Markdown), most reported first. */
export function quietFailureSummaryRows(
	rows: readonly QuietFailureSummaryRow[],
) {
	if (rows.length === 0) return "No quiet failures reported.";
	const sorted = [...rows].sort(
		(a, b) => b.n - a.n || a.kind.localeCompare(b.kind),
	);
	return [
		"| Kind | What | Client | Build | Count | People |",
		"| --- | --- | --- | --- | ---: | ---: |",
		...sorted.map(
			(row) =>
				`| ${cell(row.kind)} | ${cell(row.field ?? row.control)} | ${cell(row.client)} | ${cell(row.build)} | ${row.n} | ${row.reporters} |`,
		),
	].join("\n");
}

/** The daily issue comment: a dated line (Pacific time) and the table. */
export function quietFailureSummaryComment(
	rows: readonly QuietFailureSummaryRow[],
	hours: number,
	now: number = Date.now(),
) {
	const when = new Intl.DateTimeFormat("en-US", {
		timeZone: "America/Los_Angeles",
		dateStyle: "medium",
		timeStyle: "short",
	})
		.format(new Date(now))
		.replace(/\u202f/g, " ");
	const zone =
		new Intl.DateTimeFormat("en-US", {
			timeZone: "America/Los_Angeles",
			timeZoneName: "short",
		})
			.formatToParts(new Date(now))
			.find((part) => part.type === "timeZoneName")?.value ?? "PT";
	return `Quiet failures, last ${hours} hours (${when} ${zone})\n\n${quietFailureSummaryRows(rows)}`;
}
