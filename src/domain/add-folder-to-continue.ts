/**
 * An imported chat works in the folder of its session. When this computer has
 * not allowed that folder yet, the chat asks for it inline: the same folder
 * dialog "Add project folder" uses, then the chat continues.
 */
export type AddFolderResult =
	| { readonly kind: "added" }
	| { readonly kind: "cancelled" }
	| { readonly kind: "wrong-folder"; readonly message: string }
	| { readonly kind: "no-access"; readonly message: string };

const lastPart = (folder: string) =>
	folder
		.split(/[\\/]+/)
		.filter(Boolean)
		.at(-1) ?? folder;

export async function addFolderToContinue(
	folder: string,
	addFolder: () => Promise<{
		readonly folder: string | null;
		readonly access?: { readonly message: string } | null | undefined;
	}>,
): Promise<AddFolderResult> {
	const picked = await addFolder().catch(() => null);
	if (!picked?.folder) return { kind: "cancelled" };
	if (picked.folder !== folder)
		return {
			kind: "wrong-folder",
			message: `Pick this session's folder: ${lastPart(folder)}`,
		};
	if (picked.access)
		return { kind: "no-access", message: picked.access.message };
	return { kind: "added" };
}
