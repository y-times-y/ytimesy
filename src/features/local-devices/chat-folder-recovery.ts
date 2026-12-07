import type { DesktopBridge } from "#/domain/desktop-bridge";
import {
	desktopErrorMessage,
	FOLDER_GONE,
	FOLDER_NOT_SET_UP,
} from "#/domain/desktop-errors";

/** The bridge calls folder recovery uses; each is absent in an older app. */
export type FolderRecoveryBridge = Pick<
	NonNullable<DesktopBridge["local"]>,
	"chatFolderStatus" | "allowChatFolder" | "chooseChatFolder"
>;

/**
 * Before a move that works in the chat's folder: when this computer did not
 * pick it, a local-only chat's own folder is allowed from the app's store (the
 * app reads it by chat id, as the first message of such a chat does); any
 * other chat stops here with the plain line, so no raw error is shown, and the
 * person can choose the folder again. An older app without the status call
 * is left to the move itself, whose refusal is mapped the same way.
 */
export async function ensureChatFolder(
	local: Partial<FolderRecoveryBridge>,
	folder: string,
	sessionId: string,
) {
	if (!local.chatFolderStatus) return;
	const status = await local.chatFolderStatus(folder);
	if (status === "allowed") return;
	if (local.allowChatFolder) {
		const allowed = await local
			.allowChatFolder(sessionId)
			.catch(() => ({ ok: false as const }));
		if (allowed.ok) return;
	}
	throw new Error(status === "gone" ? FOLDER_GONE : FOLDER_NOT_SET_UP);
}

/**
 * The person chooses the folder again in the app's native dialog. The app
 * allows it only after showing it is the chat's project. `message` is why it
 * did not work (null when the person closed the dialog).
 */
export async function chooseChatFolderAgain(
	local: Partial<FolderRecoveryBridge>,
	input: { folder: string; repository: string | null },
): Promise<{ done: true } | { done: false; message: string | null }> {
	if (!local.chooseChatFolder)
		return {
			done: false,
			message: "Update the ytimesy app to choose a folder here.",
		};
	try {
		const result = await local.chooseChatFolder(input);
		if (result.status === "allowed") return { done: true };
		if (result.status === "refused")
			return { done: false, message: result.message };
		return { done: false, message: null };
	} catch (error) {
		return { done: false, message: desktopErrorMessage(error) };
	}
}
