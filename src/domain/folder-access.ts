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

/** A folder this app had open, now refused by the system. */
export const FOLDER_STOPPED_MESSAGE =
	"This computer stopped letting ytimesy open the project folder. Quit and reopen ytimesy, then send again.";

/** Its tooltip. */
export const FOLDER_STOPPED_DETAIL =
	"ytimesy opened this folder earlier, and the system now refuses it. Reopening the app asks the system again.";

/** A folder that could not be opened for a reason that is no permission (or an unknown one). */
export const FOLDER_UNOPENED_MESSAGE =
	"ytimesy could not open the project folder just now. Send again in a moment.";

/** The error class a refused folder carries in a turn's recorded cause. */
export const FOLDER_ACCESS_ERROR = "FolderAccessBlocked";
export const FOLDER_STOPPED_ERROR = "FolderAccessStopped";

export type FolderAccess =
	| { readonly ok: true }
	| {
			readonly ok: false;
			/**
			 * denied: refused, on more than one look. stopped: the same, for a
			 * folder this process opened before. failed: no look worked, and it
			 * is not a refusal.
			 */
			readonly reason:
				| "timeout"
				| "slow"
				| "denied"
				| "stopped"
				| "failed"
				| "missing";
	  };

/** What one look at a folder found: an error code, or our own word. Never any text. */
export const FOLDER_LOOK_CODES = [
	"ok",
	"EPERM",
	"EACCES",
	"ENOENT",
	"ENOTDIR",
	"EAGAIN",
	"EMFILE",
	"ENFILE",
	"EBADF",
	"ENOMEM",
	"EIO",
	"signal",
	"timeout",
	"slow",
	"unknown",
] as const;
export type FolderLookCode = (typeof FOLDER_LOOK_CODES)[number];

export const FOLDER_CHECK_OUTCOMES = [
	"opened",
	"denied",
	"stopped",
	"failed",
	"timeout",
	"slow",
	"missing",
] as const;

/** A folder look that went wrong, for the diagnostics log: which looks, their codes, and nothing of the folder. */
export type FolderCheck = {
	readonly outcome: (typeof FOLDER_CHECK_OUTCOMES)[number];
	/** The child process that lists the folder. */
	readonly probe?: FolderLookCode;
	/** This process opening the folder itself. */
	readonly look?: FolderLookCode;
	/** The first look again, a moment later. */
	readonly retry?: FolderLookCode;
	/** The workspace's git call. */
	readonly git?: FolderLookCode;
	readonly openedBefore: boolean;
	readonly ms: number;
};
