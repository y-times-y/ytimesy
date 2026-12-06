import "./local-devices.css";
import { useQueryClient } from "@tanstack/react-query";
import { Folder } from "lucide-react";
import { useState } from "react";
import { addFolderToContinue } from "#/domain/add-folder-to-continue";
import { desktopBridge } from "#/domain/desktop-bridge";

/**
 * An imported chat whose folder this computer has not allowed yet: one inline
 * line above the composer. The button opens the folder dialog (the same one
 * "Add project folder" uses); when the person picks the chat's folder, the
 * chat continues.
 */
export function AddFolderToContinue({
	folder,
	onAdded,
}: {
	readonly folder: string;
	readonly onAdded?: () => void;
}) {
	const queryClient = useQueryClient();
	const [message, setMessage] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	async function add() {
		const local = desktopBridge()?.local;
		if (!local || busy) return;
		setBusy(true);
		setMessage(null);
		const result = await addFolderToContinue(folder, () => local.addFolder());
		setBusy(false);
		if (result.kind === "wrong-folder" || result.kind === "no-access")
			setMessage(result.message);
		if (result.kind === "added" || result.kind === "no-access") {
			await queryClient.invalidateQueries({
				queryKey: ["local-allowed-folders"],
			});
			if (result.kind === "added") onAdded?.();
		}
	}
	return (
		<div className="chat-place" data-kind="add-folder-to-continue">
			<button
				type="button"
				className="session-inline-action"
				title={folder}
				disabled={busy}
				onClick={() => void add()}
			>
				<Folder className="size-3.5" aria-hidden />
				Add folder to continue
			</button>
			{message ? (
				<span role="alert" className="session-attachment-error">
					{message}
				</span>
			) : null}
		</div>
	);
}
