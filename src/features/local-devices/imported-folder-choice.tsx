import "./local-devices.css";
import { Folder } from "lucide-react";
import { useState } from "react";
import { desktopBridge } from "#/domain/desktop-bridge";
import {
	chooseAnotherFolder,
	type ImportedSendStep,
} from "#/domain/imported-chat-folder";

/**
 * A chat continued from a coding session whose folder cannot be used (gone,
 * unreadable, or too broad): one short inline choice above the composer, shown
 * only then. Another folder opens the native folder dialog; "without files"
 * works in the app's own empty folder. The message that was not sent goes as
 * soon as one is chosen.
 */
export function ImportedFolderChoice({
	chatId,
	message,
	onChosen,
}: {
	readonly chatId: string;
	readonly message: string;
	readonly onChosen: (step: ImportedSendStep) => void;
}) {
	const [busy, setBusy] = useState(false);
	async function pick() {
		const local = desktopBridge()?.local;
		if (!local || busy) return;
		setBusy(true);
		const step = await chooseAnotherFolder(() => local.addFolder());
		setBusy(false);
		if (step) onChosen(step);
	}
	async function without() {
		const local = desktopBridge()?.local;
		if (!local?.allowChatFolder || busy) return;
		setBusy(true);
		const result = await local
			.allowChatFolder(chatId, { withoutFiles: true })
			.catch(() => null);
		setBusy(false);
		if (result?.ok)
			onChosen({
				kind: "ready",
				folder: result.folder,
				note: "Working without files",
			});
	}
	return (
		<div className="chat-place" data-kind="folder-choice" role="status">
			<span className="session-attachment-error">{message}</span>
			<button
				type="button"
				className="session-inline-action"
				disabled={busy}
				onClick={() => void pick()}
			>
				<Folder className="size-3.5" aria-hidden />
				Pick another folder
			</button>
			<button
				type="button"
				className="session-inline-action"
				disabled={busy}
				title="Chat here with no one's files"
				onClick={() => void without()}
			>
				Continue without files
			</button>
		</div>
	);
}
