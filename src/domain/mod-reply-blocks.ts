import type { AccountCustomizations } from "./account-customizations";
import { loadMod, placeModSlots } from "./mod-registry";

/**
 * Reply blocks: a part of the agent's reply a mod draws as a live view.
 * A fenced block whose language a mod renders (```chart … ```), or a
 * container directive a mod renders (:::kanban{title="Sprint"} … :::).
 * Everything else, and any block not closed yet (a reply still streaming),
 * stays Markdown, so the raw text is always there to fall back to.
 */

export type ReplyBlockNames = {
	readonly fences: ReadonlySet<string>;
	readonly directives: ReadonlySet<string>;
};

export type ReplySegment =
	| { readonly kind: "markdown"; readonly text: string }
	| {
			readonly kind: "block";
			readonly via: "fence" | "directive";
			readonly name: string;
			/** What is inside the block, without its opening and closing lines. */
			readonly body: string;
			readonly attributes: Readonly<Record<string, string>>;
			/** The block as written: the fallback, and what a crash shows. */
			readonly raw: string;
	  };

/** Blocks drawn in one reply at most; later ones stay text. */
export const MAX_BLOCKS_PER_REPLY = 20;
/** A block larger than this stays text. */
export const MAX_BLOCK_CHARS = 64_000;
const MAX_ATTRIBUTES = 10;
const MAX_ATTRIBUTE_CHARS = 200;

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`{]*)/;
const DIRECTIVE_OPEN =
	/^ {0,3}:::[ \t]*([a-z][a-z0-9-]*)[ \t]*(\{[^}\n]*\})?[ \t]*$/;
const DIRECTIVE_CLOSE = /^ {0,3}:::[ \t]*$/;

function closesFence(line: string, fence: string) {
	const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
	return Boolean(
		match?.[1] && match[1][0] === fence[0] && match[1].length >= fence.length,
	);
}

/** `{title="Sprint 12" columns="3"}`: quoted values only, short and few. */
export function parseDirectiveAttributes(
	text: string | undefined,
): Record<string, string> {
	const attributes: Record<string, string> = {};
	if (!text) return attributes;
	const pair = /([a-z][a-z0-9-]{0,23})="([^"]*)"/gi;
	let count = 0;
	for (const match of text.matchAll(pair)) {
		if (count++ >= MAX_ATTRIBUTES) break;
		const [, key, value] = match;
		if (key && value !== undefined)
			attributes[key.toLowerCase()] = value.slice(0, MAX_ATTRIBUTE_CHARS);
	}
	return attributes;
}

/** The index of the line that ends a code fence opened at `from`, or -1. */
function fenceEnd(lines: readonly string[], from: number, fence: string) {
	for (let index = from + 1; index < lines.length; index++)
		if (closesFence(lines[index] ?? "", fence)) return index;
	return -1;
}

/** The closing `:::` of a directive opened at `from` (code fences inside it skipped), or -1. */
function directiveEnd(lines: readonly string[], from: number) {
	for (let index = from + 1; index < lines.length; index++) {
		const line = lines[index] ?? "";
		const fence = FENCE_OPEN.exec(line)?.[1];
		if (fence) {
			const end = fenceEnd(lines, index, fence);
			if (end < 0) return -1;
			index = end;
			continue;
		}
		if (DIRECTIVE_CLOSE.test(line)) return index;
	}
	return -1;
}

/**
 * A reply cut into Markdown and the blocks installed mods draw. With no
 * names, or no block, it is one Markdown segment holding the text as is.
 */
export function splitReplyBlocks(
	text: string,
	names: ReplyBlockNames,
): readonly ReplySegment[] {
	if (!names.fences.size && !names.directives.size)
		return [{ kind: "markdown", text }];
	const lines = text.split("\n");
	const segments: ReplySegment[] = [];
	let markdown: string[] = [];
	let blocks = 0;
	const flush = () => {
		if (markdown.length)
			segments.push({ kind: "markdown", text: markdown.join("\n") });
		markdown = [];
	};
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index] ?? "";
		const fence = FENCE_OPEN.exec(line);
		if (fence?.[1]) {
			const end = fenceEnd(lines, index, fence[1]);
			const language = (fence[2] ?? "").toLowerCase();
			if (end < 0) {
				// Not closed (yet): the rest is Markdown.
				markdown.push(...lines.slice(index));
				break;
			}
			const raw = lines.slice(index, end + 1).join("\n");
			if (
				names.fences.has(language) &&
				blocks < MAX_BLOCKS_PER_REPLY &&
				raw.length <= MAX_BLOCK_CHARS
			) {
				flush();
				blocks++;
				segments.push({
					kind: "block",
					via: "fence",
					name: language,
					body: lines.slice(index + 1, end).join("\n"),
					attributes: {},
					raw,
				});
			} else markdown.push(...lines.slice(index, end + 1));
			index = end;
			continue;
		}
		const directive = DIRECTIVE_OPEN.exec(line);
		if (directive?.[1] && names.directives.has(directive[1])) {
			const end = directiveEnd(lines, index);
			const raw = end < 0 ? "" : lines.slice(index, end + 1).join("\n");
			if (
				end >= 0 &&
				blocks < MAX_BLOCKS_PER_REPLY &&
				raw.length <= MAX_BLOCK_CHARS
			) {
				flush();
				blocks++;
				segments.push({
					kind: "block",
					via: "directive",
					name: directive[1],
					body: lines.slice(index + 1, end).join("\n"),
					attributes: parseDirectiveAttributes(directive[2]),
					raw,
				});
				index = end;
				continue;
			}
		}
		markdown.push(line);
	}
	flush();
	return segments.length ? segments : [{ kind: "markdown", text }];
}

/** One installed renderer, as the agent's instructions name it. */
export type ReplyRenderer = {
	readonly via: "fence" | "directive";
	readonly name: string;
	readonly hint: string;
};

/** The agent hears of this many renderers at most. */
const MAX_RENDERERS_IN_INSTRUCTIONS = 8;

/**
 * The renderers the person's running mods add (turned-off mods left out; a
 * name two mods claim keeps its first owner, as on the page).
 */
export function replyRenderersOf(
	bundle: AccountCustomizations,
): readonly ReplyRenderer[] {
	const mods = (bundle.mods ?? [])
		.map((source) => loadMod(source))
		.filter((mod) => mod !== null);
	return placeModSlots(mods, {
		safeMode: false,
		off: new Set(bundle.off ?? []),
	}).replyBlocks.map(({ slot }) => ({
		via: slot.fence ? "fence" : "directive",
		name: (slot.fence ?? slot.directive) as string,
		hint: slot.hint,
	}));
}

/**
 * The one line the agent reads about the renderers (null with none): what
 * each block is for, so it can use one when a view says it better than text.
 */
export function replyRenderersInstructions(
	renderers: readonly ReplyRenderer[],
): string | null {
	const shown = renderers.slice(0, MAX_RENDERERS_IN_INSTRUCTIONS);
	if (!shown.length) return null;
	const list = shown
		.map(
			(renderer) =>
				`${renderer.via === "fence" ? `\`\`\`${renderer.name}` : `:::${renderer.name}`} (${renderer.hint})`,
		)
		.join("; ");
	return `Live blocks: the person's app draws these blocks in your replies as interactive views. Use one when it shows the answer better than prose, with only the described content inside; a fenced block closes with \`\`\`, a directive with ::: on its own line. ${list}.`;
}
