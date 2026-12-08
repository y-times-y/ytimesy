/**
 * A damaged local store was set aside at open (store.ts): the person is told
 * once, in a native message box (no web UI, so the page bundle is untouched).
 * The notice is a small file in the store's directory, written before anything
 * is shown and removed only after the box was shown, so a quit in between
 * shows it at the next start. It holds a time and one flag, never content.
 */
import fs from "node:fs";
import path from "node:path";

export type StoreNotice = {
	readonly at: string;
	/** An older backup was restored; false: the store started empty. */
	readonly restored: boolean;
};

const NOTICE_FILE = "store-notice.json";

export function recordStoreNotice(dir: string, notice: StoreNotice) {
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	const target = path.join(dir, NOTICE_FILE);
	const temporary = `${target}.${process.pid}.tmp`;
	const fd = fs.openSync(temporary, "w", 0o600);
	try {
		fs.writeSync(fd, JSON.stringify(notice));
		fs.fsyncSync(fd);
	} finally {
		fs.closeSync(fd);
	}
	fs.renameSync(temporary, target);
}

export function pendingStoreNotice(dir: string): StoreNotice | null {
	try {
		const value = JSON.parse(
			fs.readFileSync(path.join(dir, NOTICE_FILE), "utf8"),
		);
		if (typeof value?.at !== "string") return null;
		return { at: value.at, restored: value.restored === true };
	} catch {
		return null;
	}
}

export type NoticeBox = (options: {
	type: "info";
	message: string;
	detail: string;
	buttons: string[];
	noLink: true;
}) => Promise<unknown>;

/** Shows the pending notice once, then removes it. True when one was shown. */
export async function showStoreNotice(dir: string, show: NoticeBox) {
	const notice = pendingStoreNotice(dir);
	if (!notice) return false;
	await show({
		type: "info",
		message: notice.restored
			? "Your local chats were restored from a backup"
			: "Your local chats were reset",
		detail: `${
			notice.restored
				? "The local chat database was damaged, so the newest backup was put in its place. Chats from after that backup may be missing here."
				: "The local chat database was damaged and no backup was found, so it started empty."
		} The damaged file was kept next to it in the chats folder (named "chats.db.damaged-…"). Your chats on ytimesy.com are not affected.`,
		buttons: ["OK"],
		noLink: true,
	});
	fs.rmSync(path.join(dir, NOTICE_FILE), { force: true });
	return true;
}
