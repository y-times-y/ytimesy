import type { OpenFile } from "#/domain/edited-file-panel";
import type { FileChangeEntry } from "#/domain/session-item";
import { fileChangeForPath } from "#/domain/workspace-file-tree";
import { FileTypeIcon } from "./file-type-icon";

export function FileMentionButton({
	path,
	name,
	lines,
	change,
	edit = false,
	onOpenFile,
}: {
	path: string;
	name: string;
	/** The lines the reference points at ("510–525"), shown in its tooltip. */
	lines?: string | null;
	change?: FileChangeEntry["change"];
	/** An edit tool call's file: opens its diff (Changes), not the file. */
	edit?: boolean;
	onOpenFile?: OpenFile;
}) {
	const chip = (
		<span className="session-file-chip">
			<FileTypeIcon path={path} />
			<span className="session-file-name" data-change={change}>
				{name}
			</span>
		</span>
	);
	if (!onOpenFile) return chip;
	return (
		<button
			type="button"
			className="session-file-open"
			title={
				edit
					? `Show changes to ${path}`
					: `Open ${path}${lines ? ` (lines ${lines})` : ""}`
			}
			data-path={path}
			onClick={() => (edit ? onOpenFile(path, "edit") : onOpenFile(path))}
		>
			{chip}
		</button>
	);
}

export function mentionedFileChange(
	path: string,
	changes: readonly FileChangeEntry[],
) {
	return fileChangeForPath(changes, path);
}
