import { attachmentSizeLabel } from "./message-attachment";
import type { FileChangeEntry } from "./session-item";

type FilePreviewKind = "markdown" | "svg" | "image" | "code";

export type WorkspaceFilePreview =
	| { kind: "text"; text: string }
	| { kind: "image"; dataUrl: string }
	| { kind: "unavailable"; reason: string };

export function filePreviewKind(path: string): FilePreviewKind {
	if (/\.(md|markdown|mdx)$/i.test(path)) return "markdown";
	if (/\.svg$/i.test(path)) return "svg";
	if (/\.(png|jpe?g|gif|webp|ico|avif)$/i.test(path)) return "image";
	return "code";
}

const VIDEO = /\.(mp4|m4v|mov|webm|mkv|avi)$/i;
const AUDIO = /\.(mp3|m4a|wav|aac|flac|ogg)$/i;

/**
 * What the button on a file does, on the computer the file is on. Only plain
 * media opens in its own app; anything else (an agent may write a script) is
 * shown in its folder instead of run.
 */
export function fileOpenLabel(
	path: string,
): "Play" | "Open" | "Show in folder" {
	if (VIDEO.test(path) || AUDIO.test(path)) return "Play";
	if (filePreviewKind(path) === "image" || /\.pdf$/i.test(path)) return "Open";
	return "Show in folder";
}

/** The line in place of a diff for a changed file that has none. */
export function noDiffLine(change: FileChangeEntry): string {
	if (change.additions + change.deletions > 0) return "Too large to preview.";
	const { path, size } = change;
	const kind = VIDEO.test(path)
		? "Video"
		: AUDIO.test(path)
			? "Audio"
			: filePreviewKind(path) === "image"
				? "Image"
				: /\.pdf$/i.test(path)
					? "PDF"
					: size === undefined
						? null
						: "Not a text file";
	if (!kind) return "No diff preview for this file.";
	return size === undefined ? kind : `${kind}, ${attachmentSizeLabel(size)}`;
}
