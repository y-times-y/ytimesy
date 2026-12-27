/**
 * Words for a project folder this computer cannot open yet. On macOS the
 * Documents, Desktop and Downloads folders sit behind a privacy prompt; a
 * process that touches them before the person answers stalls inside the
 * system call, which used to leave a chat on "Starting..." with no reason.
 */

/** Shown in the chat and in the app: short, one line. */
export const FOLDER_ACCESS_MESSAGE =
	"ytimesy needs access to this folder. Allow it in System Settings > Privacy & Security > Files and Folders, then send again.";

/** The tooltip: what is going on and what to do. */
export const FOLDER_ACCESS_DETAIL =
	"macOS asks before an app reads Documents, Desktop or Downloads, and the answer was not given or was no. Open System Settings > Privacy & Security > Files and Folders, turn ytimesy on, then send again. Choosing the folder with Add project folder also asks.";

/** A folder that is not refused, only not answering: a busy computer, never a permission. */
export const FOLDER_SLOW_MESSAGE =
	"This computer is too busy to open the project folder right now. Send again in a moment.";

/** The error class a refused folder carries in a turn's recorded cause. */
export const FOLDER_ACCESS_ERROR = "FolderAccessBlocked";

export type FolderAccess =
	| { readonly ok: true }
	| {
			readonly ok: false;
			readonly reason: "timeout" | "slow" | "denied" | "missing";
	  };
