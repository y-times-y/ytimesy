import "./local-devices.css";
import { Folder } from "lucide-react";
import { toast } from "sonner";
import { MenuSelect } from "#/components/ui/menu-select";
import { desktopBridge } from "#/domain/desktop-bridge";

const ADD_FOLDER = "\u0000add";

/** The last part of a folder path, for the chip (either separator). */
export function folderName(folder: string) {
	const parts = folder.split(/[\\/]+/).filter(Boolean);
	return parts.at(-1) ?? folder;
}

/**
 * Where a new local chat works: one of the folders the computer's owner
 * allowed (the desktop app refuses any other). On this computer the list ends
 * with "Add folder…"; another computer's folders are added in its own app.
 */
export function LocalFolderChip({
	folders,
	folder,
	onFolderChange,
	canAdd,
}: {
	readonly folders: readonly { readonly name: string; readonly path: string }[];
	folder: string | null;
	onFolderChange: (folder: string) => void;
	/** This computer: the folder dialog is here. */
	canAdd: boolean;
}) {
	async function addFolder() {
		const local = desktopBridge()?.local;
		if (!local) return;
		const picked = await local.addFolder().catch(() => null);
		if (picked?.folder) onFolderChange(picked.folder);
		if (picked?.access) toast.error(picked.access.message);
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
					...folders.map(({ name, path }) => ({
						value: path,
						label: name,
						title: path,
						textValue: name,
					})),
					...(canAdd
						? [
								{
									value: ADD_FOLDER,
									label: "Add project folder…",
									textValue: "Add folder",
								},
							]
						: []),
				]}
				placeholder={canAdd ? "Choose a project" : "No project offered"}
				valueLabel={folder ? folderName(folder) : undefined}
				aria-label="Project folder"
			/>
		</div>
	);
}
