import { marked, type Token } from "marked";
import {
	type EventKind,
	eventMarker,
	statusMarker,
	withEventLinesAsParagraphs,
} from "#/domain/agent-events";
import { normalizeArtifactFences } from "#/domain/artifact";

/** A reply's blocks. Event lines and cards stand on their own, as on the web. */
export const replyTokens = (text: string): Token[] =>
	marked.lexer(normalizeArtifactFences(withEventLinesAsParagraphs(text)), {
		gfm: true,
	});

/** The status a paragraph starts with, and its words without the marker. */
export function statusLine(
	token: Token,
): { readonly kind: EventKind; readonly tokens: Token[] } | null {
	if (token.type !== "paragraph") return null;
	const marker = eventMarker(token.raw) ?? statusMarker(token.raw);
	if (!marker) return null;
	return {
		kind: marker.kind,
		tokens: marked.Lexer.lexInline(token.raw.slice(marker.length).trim(), {
			gfm: true,
		}),
	};
}

/** Whether a code block's closing fence has arrived. */
export const fenceClosed = (raw: string) =>
	/\n[ \t]*(?:`{3,}|~{3,})[ \t]*\n*$/.test(raw);
