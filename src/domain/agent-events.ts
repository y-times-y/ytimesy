/**
 * Event lines and status paragraphs in an agent's reply (`::finished …`,
 * `:needs-you: …`): how they are read, for the web, the desktop and the phone.
 * What they are is told in src/features/sessions/agent-references.ts.
 */

export const EVENT_KINDS = [
	"finished",
	"needs-you",
	"merged",
	"failed",
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export function isEventKind(value: unknown): value is EventKind {
	return EVENT_KINDS.includes(value as EventKind);
}

const EVENT_MARKER = new RegExp(
	`^::(?:(${EVENT_KINDS.join("|")})(?=\\s|$)|event\\{\\s*kind\\s*=\\s*["']?(${EVENT_KINDS.join("|")})["']?\\s*\\})[ \\t]*`,
);

/** The event a paragraph's text starts with, and the marker's length; null for prose. */
export function eventMarker(
	text: string,
): { readonly kind: EventKind; readonly length: number } | null {
	const match = EVENT_MARKER.exec(text);
	if (!match) return null;
	return {
		kind: (match[1] ?? match[2]) as EventKind,
		length: match[0].length,
	};
}

/**
 * The longest event text drawn as a centered line; it fits one line of the
 * narrowest chat column. Longer text is a status paragraph.
 */
export const EVENT_LINE_MAX_LENGTH = 60;

/** Whether an event's text (without its marker) fits one centered line. */
export function fitsEventLine(text: string): boolean {
	return text.replace(/\s+/g, " ").trim().length <= EVENT_LINE_MAX_LENGTH;
}

const STATUS_MARKER = new RegExp(`^:(${EVENT_KINDS.join("|")}):[ \\t]*`);

/** The status a paragraph's text starts with (`:needs-you: …`), and the marker's length. */
export function statusMarker(
	text: string,
): { readonly kind: EventKind; readonly length: number } | null {
	const match = STATUS_MARKER.exec(text);
	if (!match) return null;
	return { kind: match[1] as EventKind, length: match[0].length };
}

/**
 * Event lines and status paragraphs as paragraphs of their own: a blank
 * line before and after each, so a line under prose does not join its
 * paragraph. Lines in code fences and indented lines (lists, quotes,
 * code) stay as they are.
 */
export function withEventLinesAsParagraphs(markdown: string): string {
	if (!markdown.includes(":")) return markdown;
	const out: string[] = [];
	let fence: string | null = null;
	let afterEvent = false;
	for (const line of markdown.split("\n")) {
		const opener = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
		if (opener && !fence) fence = opener;
		else if (
			opener &&
			opener[0] === fence?.[0] &&
			opener.length >= fence.length
		)
			fence = null;
		const event =
			!fence &&
			!opener &&
			(eventMarker(line) !== null || statusMarker(line) !== null);
		const blankBefore = event || afterEvent;
		if (blankBefore && line !== "" && out.length && out.at(-1) !== "")
			out.push("");
		out.push(line);
		afterEvent = event;
	}
	return out.join("\n");
}
