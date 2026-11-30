import "./local-devices.css";
import { Folder } from "lucide-react";
import { MenuSelect } from "#/components/ui/menu-select";
import { desktopBridge, type LocalChatsState } from "#/domain/desktop-bridge";

const ADD_FOLDER = "\u0000add";

/** The last part of a folder path, for the chip (either separator). */
export function folderName(folder: string) {
	const parts = folder.split(/[\\/]+/).filter(Boolean);
	return parts.at(-1) ?? folder;
}

/**
 * Where a new local chat works: one of the folders the user picked on this
 * computer (the desktop app refuses any other), or "Add folder…".
 */
export function LocalFolderChip({
	state,
	folder,
	onFolderChange,
}: {
	state: LocalChatsState;
	folder: string | null;
	onFolderChange: (folder: string) => void;
}) {
	async function addFolder() {
		const local = desktopBridge()?.local;
		if (!local) return;
		const picked = await local.addFolder().catch(() => null);
		if (picked?.folder) onFolderChange(picked.folder);
	}
	return (
		<div className="local-folder-chip" data-kind="local-folder">
			<Folder className="size-3.5" aria-hidden />
			<MenuSelect
				value={folder ?? ""}
				onValueChange={(value) => {
					if (value === ADD_FOLDER) void addFolder();
					else onFolderChange(value);
				}}
				options={[
					...state.folders.map((path) => ({
						value: path,
						label: folderName(path),
						title: path,
						textValue: folderName(path),
					})),
					{ value: ADD_FOLDER, label: "Add folder…", textValue: "Add folder" },
				]}
				placeholder="Choose a folder on this computer"
				valueLabel={folder ? folderName(folder) : undefined}
				aria-label="Folder on this computer"
			/>
		</div>
	);
}
