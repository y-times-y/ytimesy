/**
 * A cloud machine whose disk is full must stay usable. Production 2026-12-31:
 * a swap file filled a chat's disk, and then no command, checkpoint or Git
 * step could run there, not even the `rm` that would have freed it.
 *
 * So each machine keeps a reserve: a file that takes space and holds nothing.
 * The first command that finds the disk full deletes it before it runs, and
 * the next look at the checkout makes it again once there is room.
 */
const DISK_RESERVE_FILE = "/var/tmp/ytimesy-disk-reserve";
const DISK_RESERVE_MB = 256;
/** A disk with less free than this is left alone: the reserve would crowd it. */
const FREE_MB_TO_MAKE_RESERVE = 1_024;
const FREE_MB_COUNTED_AS_FULL = 16;
/** With the reserve just released a full disk shows about its size as free. */
export const FREE_MB_WORTH_A_WARNING = DISK_RESERVE_MB + 64;

const freeMegabytes = (directory: string) =>
	`$(( $(stat -f -c '%a*%S' ${directory}) / 1048576 ))`;

/** Shell that never prints, reads stdin or fails, whatever happens inside. */
const quietly = (shell: string) =>
	`( ${shell} ) >/dev/null 2>&1 </dev/null || :`;

export function keepDiskReserveShell(file = DISK_RESERVE_FILE) {
	return quietly(
		`[ ! -e ${file} ] && [ ${freeMegabytes(`"$(dirname ${file})"`)} -ge ${FREE_MB_TO_MAKE_RESERVE} ] && fallocate -l ${DISK_RESERVE_MB}M ${file}`,
	);
}

/**
 * ext4 keeps 5% of a disk for root (819 MB of 16 GB). A file root wrote, as
 * that swap file was, fills this part too, and then the freed reserve goes to
 * root alone. Without the hold it goes to the chat's user.
 */
const releaseReserve = (file: string) =>
	`disk=$(findmnt -nvo SOURCE -T ${file}); rm -f ${file}; [ ${freeMegabytes(`"$(dirname ${file})"`)} -lt ${FREE_MB_COUNTED_AS_FULL} ] && sudo -n tune2fs -r 0 "$disk"`;

/** `command`, run after giving the reserve back to a full disk. */
export function withDiskReserve(command: string, file = DISK_RESERVE_FILE) {
	return `${quietly(
		`[ -e ${file} ] && [ ${freeMegabytes(file)} -lt ${FREE_MB_COUNTED_AS_FULL} ] && { ${releaseReserve(file)}; }`,
	)}
${command}`;
}

/** What was asked for, for a stand-in machine that knows commands by their text. */
export const withoutDiskReserve = (command: string) =>
	command.replace(withDiskReserve(""), "");

export const DISK_FULL_MESSAGE =
	"This chat's machine has no free disk space, so it cannot run commands. Delete large files on it in this chat's terminal (look in /tmp first), then retry. Your messages are saved; changes that were not pushed may exist only on that machine.";

/** `reason` of an edge refusal for a machine whose disk is full. */
export const DISK_FULL_REFUSAL = "disk-full";

export class WorkspaceDiskFull extends Error {
	constructor() {
		super(DISK_FULL_MESSAGE);
		this.name = "WorkspaceDiskFull";
	}
}

/** Whether a guest command's error output says that the disk is full. */
export function saysDiskFull(stderr: string): boolean {
	return /no space left on device|\bENOSPC\b/i.test(stderr);
}

/** Matched by its fixed wording: Effect and the box's edge client both wrap or rebuild the error. */
export function isWorkspaceDiskFull(error: unknown, depth = 0): boolean {
	if (depth > 4 || !(error instanceof Error)) return false;
	return (
		error.message.includes(DISK_FULL_MESSAGE) ||
		isWorkspaceDiskFull(error.cause, depth + 1)
	);
}
