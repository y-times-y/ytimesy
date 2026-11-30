import type { ModelMessage } from "ai";
import { z } from "zod";
import {
	AGENT_ATTACHMENT_DIRECTORY,
	isViewableImage,
	type MessageAttachment,
} from "./message-attachment";

export const Y_SQUARED_VIEW_IMAGE_TOOL = "view_image";
/** Largest image Y² looks at: there is no image library to scale one down. */
export const Y_SQUARED_IMAGE_BYTES = 3_000_000;
/** Most attachments one start_thread / message_thread forwards. */
export const Y_SQUARED_FORWARD_LIMIT = 4;
/** Starts the text part of a viewed image's result: what the history strip looks for. */
export const Y_SQUARED_IMAGE_MARK = "Attached image ";

export const Y_SQUARED_VIEW_IMAGE_DESCRIPTION =
	"Look at an image the person attached to a message in THIS chat (PNG, JPEG, GIF or WebP, up to 3 MB). Pass the attachment's name (or its id). Returns the picture itself. Nothing else can be viewed. Never describe an attached image you did not view.";
export const viewImageInput = z.object({
	attachment: z
		.string()
		.min(1)
		.max(400)
		.describe("The attachment's name or id (an old-style path also works)"),
});
export const forwardAttachmentsField = z
	.array(z.string().min(1).max(400))
	.max(Y_SQUARED_FORWARD_LIMIT)
	.optional()
	.describe(
		"Names or ids of files the person attached in THIS chat, to pass on with the message (at most 4)",
	);

/** The attachment a name, id or old-style path points at, among this chat's own. */
export function findAttachment(
	attachments: readonly MessageAttachment[],
	reference: string,
) {
	const ref = reference.trim();
	const byId = attachments.find((a) => a.id === ref);
	if (byId) return byId;
	const base = ref.startsWith(AGENT_ATTACHMENT_DIRECTORY + "/")
		? ref.slice(AGENT_ATTACHMENT_DIRECTORY.length + 1)
		: ref;
	const [first, ...rest] = base.split("/");
	if (rest.length && first) {
		const byPath = attachments.find(
			(a) => a.id === first && a.name === rest.join("/"),
		);
		if (byPath) return byPath;
	}
	// The newest one wins when two messages reuse a name.
	return [...attachments].reverse().find((a) => a.name === base);
}

const LINE =
	/^- \/tmp\/ytimesy-attachments\/([0-9a-f-]{36})\/(.+) \((.+), (empty|[\d.]+ (?:KB|MB))\)$/;

const NOTE_START =
	/\n\nThe user attached (?:a file|files), saved on your machine:\n/;

/** The files a message's attachment note lists, for loading their text. */
export function ySquaredNoteAttachments(text: string) {
	const at = text.search(NOTE_START);
	if (at < 0) return [];
	return text
		.slice(at)
		.split("\n")
		.slice(3)
		.flatMap((line) => {
			const match = LINE.exec(line);
			return match
				? [
						{
							id: match[1] ?? "",
							name: match[2] ?? "",
							kind: match[3] ?? "",
							size: match[4] ?? "",
						},
					]
				: [];
		});
}

/** Text Y² reads inline: its share per file and per message. */
export const Y_SQUARED_TEXT_FILE_BYTES = 24 * 1024;
export const Y_SQUARED_TEXT_MESSAGE_BYTES = 64 * 1024;

const TEXT_EXTENSIONS =
	/\.(txt|md|markdown|log|json|jsonl|ya?ml|toml|ini|csv|tsv|diff|patch|xml|html?|css|scss|sql|sh|bash|zsh|env|conf|cfg|properties|py|rb|go|rs|java|kt|swift|c|h|cc|cpp|hpp|cs|php|js|mjs|cjs|jsx|ts|tsx|vue|svelte|lua|pl|r|dart|gradle)$/i;

/** Whether a file is text Y² may be shown (pasted text, a text type or a known text extension). */
export function isTextLikeAttachment(name: string, mediaType: string) {
	const type = mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
	return (
		/^pasted-\d+\.txt$/.test(name) ||
		type.startsWith("text/") ||
		/^application\/(json|x-ndjson|xml|yaml|x-yaml|toml|x-sh|sql|x-patch|x-diff)$/.test(
			type,
		) ||
		TEXT_EXTENSIONS.test(name)
	);
}

function sizeLabel(bytes: number) {
	return bytes < 1024 * 1024
		? `${Math.max(1, Math.round(bytes / 1024))} KB`
		: `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * One text attachment as Y² reads it: a fenced block labelled with the name
 * and size. At most \`allowance\` bytes of it are shown; a longer file gets its
 * first part and a note on passing the whole file to a thread. Null for a
 * binary file (a NUL byte in what was read).
 */
export function ySquaredTextBlock(
	name: string,
	bytes: Uint8Array,
	allowance: number,
) {
	const shown = Math.max(0, Math.min(allowance, Y_SQUARED_TEXT_FILE_BYTES));
	const head = bytes.subarray(0, shown);
	if (head.includes(0)) return null;
	const text = new TextDecoder("utf-8").decode(head).replace(/\uFFFD+$/, "");
	const longest = Math.max(
		2,
		...(text.match(/`+/g) ?? []).map((run) => run.length),
	);
	const fence = "`".repeat(longest + 1);
	const cut =
		bytes.length > head.length
			? `\n[Shown: the first ${sizeLabel(head.length)} of ${sizeLabel(bytes.length)}. To pass the whole file to a thread, name it in \`attachments\`.]`
			: "";
	return {
		block: `${fence} ${name} (${sizeLabel(bytes.length)})\n${text}\n${fence}${cut}`,
		used: head.length,
	};
}

/**
 * withAttachmentNote's note, as Y² reads it: each file named, no path (Y² has no
 * machine), images pointing at view_image.
 */
export function ySquaredAttachmentNote(
	text: string,
	/** Text blocks by attachment id, from ySquaredTextBlock. */
	expansions?: ReadonlyMap<string, string>,
) {
	const at = text.search(NOTE_START);
	if (at < 0) return text;
	const notes: string[] = [];
	for (const line of text.slice(at).split("\n").slice(3)) {
		const match = LINE.exec(line);
		if (!match) continue;
		const [, id = "", name, kind = "", size] = match;
		const pasted = kind.startsWith("pasted text");
		const expanded = expansions?.get(id);
		if (expanded) {
			notes.push(
				`The person attached ${name} (${pasted ? "pasted text" : kind}, ${size}); its text follows. To pass it on to a thread, name it in attachments.\n${expanded}`,
			);
			continue;
		}
		notes.push(
			!pasted && isViewableImage(kind)
				? "The person attached " +
						name +
						" (image, " +
						size +
						"). Use " +
						Y_SQUARED_VIEW_IMAGE_TOOL +
						" to look at it."
				: "The person attached " +
						name +
						" (" +
						(pasted ? "pasted text" : kind) +
						", " +
						size +
						"); you cannot open it, only forward it with attachments.",
		);
	}
	return notes.length ? text.slice(0, at) + "\n\n" + notes.join("\n") : text;
}

/**
 * Y²'s model input: user messages carry the Y² note, and the reasoning of
 * earlier turns is left out. Claude binds each thinking block to the system
 * prompt it was made under, and Y²'s prompt changes with every deploy and
 * crew change, so a resumed Y² chat whose history held old thinking blocks
 * failed with a 400 ("Your model provider turned this request down"). Y² has
 * no use for its old reasoning; the current turn's stays (a tool loop needs
 * it). Idempotent.
 */
export function ySquaredModelMessages(
	messages: readonly ModelMessage[],
	expansions?: ReadonlyMap<string, string>,
): ModelMessage[] {
	let lastUser = -1;
	messages.forEach((message, index) => {
		if (message.role === "user") lastUser = index;
	});
	return messages.flatMap((message, index): ModelMessage[] => {
		if (
			message.role === "assistant" &&
			index < lastUser &&
			Array.isArray(message.content) &&
			message.content.some((part) => part.type === "reasoning")
		) {
			const content = message.content.filter(
				(part) => part.type !== "reasoning",
			);
			return content.length ? [{ ...message, content }] : [];
		}
		if (message.role !== "user") return [message];
		if (typeof message.content === "string") {
			const content = ySquaredAttachmentNote(message.content, expansions);
			return [content === message.content ? message : { ...message, content }];
		}
		return [
			{
				...message,
				content: message.content.map((part) =>
					part.type === "text"
						? { ...part, text: ySquaredAttachmentNote(part.text, expansions) }
						: part,
				),
			},
		];
	});
}

export const viewedImageNote = (name: string) =>
	Y_SQUARED_IMAGE_MARK +
	name +
	" was viewed earlier; its pixels are not kept. Call view_image again to look at it again.";

/** A viewed image's bytes replaced by a short note: what is persisted, never the pixels. */
export function withoutViewedImages<T extends readonly ModelMessage[]>(
	messages: T,
): T {
	let changed = false;
	const next = messages.map((message) => {
		if (message.role !== "tool") return message;
		const content = message.content.map((part) => {
			if (
				part.type !== "tool-result" ||
				part.toolName !== Y_SQUARED_VIEW_IMAGE_TOOL ||
				part.output.type !== "content"
			)
				return part;
			const first = part.output.value[0];
			if (
				first?.type !== "text" ||
				!first.text.startsWith(Y_SQUARED_IMAGE_MARK) ||
				part.output.value.every((v) => v.type === "text")
			)
				return part;
			changed = true;
			const name =
				first.text.slice(Y_SQUARED_IMAGE_MARK.length).split(" (")[0] ?? "";
			return {
				...part,
				output: { type: "text" as const, value: viewedImageNote(name) },
			};
		});
		return { ...message, content } as ModelMessage;
	});
	return (changed ? next : messages) as unknown as T;
}
