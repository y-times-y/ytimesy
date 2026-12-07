/**
 * Files dragged onto the composer (from Finder, Explorer, the desktop) are
 * attached like the paperclip's. While dragging, browsers list the item
 * kinds but not the files themselves; on drop the files are readable.
 */

/** During a drag: whether it carries files (so the composer accepts the drop). */
export function carriesFiles(transfer: DataTransfer | null): boolean {
	return !!transfer && [...transfer.items].some((item) => item.kind === "file");
}

/** On drop: the files, none when only text or a link was dropped. */
export function droppedFiles(transfer: DataTransfer | null): File[] {
	return transfer ? [...transfer.files] : [];
}
