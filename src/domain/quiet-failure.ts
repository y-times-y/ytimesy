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

export const QUIET_MISMATCH_FIELDS = ["model", "place"] as const;
export type QuietMismatchField = (typeof QUIET_MISMATCH_FIELDS)[number];

export const QUIET_CLIENTS = ["web", "desktop"] as const;
export type QuietClient = (typeof QUIET_CLIENTS)[number];

const word = (max: number) =>
	z.string().regex(new RegExp(`^[A-Za-z0-9._+-]{1,${max}}$`));

export const quietFailureEventSchema = z.strictObject({
	kind: z.enum(QUIET_FAILURE_KINDS),
	control: z.enum(QUIET_CONTROLS),
	field: z.enum(QUIET_MISMATCH_FIELDS).optional(),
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
	readonly control?: QuietControl;
	readonly field?: QuietMismatchField;
	/** A thrown value: only its class name is kept. */
	readonly error?: unknown;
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
	const field = listed(QUIET_MISMATCH_FIELDS, input.field);
	const version = word(32).safeParse(context.clientVersion);
	const build = word(64).safeParse(context.build);
	const event: QuietFailureEvent = {
		kind,
		control: listed(QUIET_CONTROLS, input.control) ?? "none",
		...(field ? { field } : {}),
		...("error" in input ? { errorClass: errorClassOf(input.error) } : {}),
		build: build.success ? build.data : "unknown",
		client: listed(QUIET_CLIENTS, context.client) ?? "web",
		...(version.success ? { clientVersion: version.data } : {}),
		routeKind: routeName(context.path) ?? "/",
	};
	return quietFailureEventSchema.parse(event);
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
