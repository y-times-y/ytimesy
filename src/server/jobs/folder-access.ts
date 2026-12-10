import { spawn } from "node:child_process";
import fs from "node:fs";
import {
	FOLDER_ACCESS_DETAIL,
	FOLDER_ACCESS_MESSAGE,
	type FolderAccess,
} from "../../domain/folder-access";

/** How long a folder may take to open before it counts as waiting on a permission prompt. */
export const FOLDER_ACCESS_TIMEOUT_MS = 5_000;

/**
 * Whether this process can open a folder, within a bound. A folder behind the
 * macOS privacy prompt makes the first read wait for the person's answer; the
 * probe runs in a child that is killed at the bound, so nothing here (or in
 * the turn that asked) waits for it. Content-free: only the folder is
 * touched, nothing is read from it.
 */
export function checkFolderAccess(
	folder: string,
	options: {
		readonly timeoutMs?: number;
		/** A test's stand-in for the probe command (run with the folder as its cwd). */
		readonly probe?: {
			readonly file: string;
			readonly args: readonly string[];
		};
	} = {},
): Promise<FolderAccess> {
	const timeoutMs = options.timeoutMs ?? FOLDER_ACCESS_TIMEOUT_MS;
	if (process.platform === "win32" && !options.probe)
		return withinBound(
			fs.promises.readdir(folder).then(
				(): FolderAccess => ({ ok: true }),
				(error): FolderAccess => ({ ok: false, reason: classify(error) }),
			),
			timeoutMs,
		);
	const probe = options.probe ?? { file: "/bin/ls", args: ["-A", "."] };
	return new Promise((resolve) => {
		let settled = false;
		let child: ReturnType<typeof spawn> | undefined;
		const done = (result: FolderAccess) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			try {
				child?.kill("SIGKILL");
			} catch {
				// Already gone.
			}
			resolve(result);
		};
		const timer = setTimeout(
			() => done({ ok: false, reason: "timeout" }),
			timeoutMs,
		);
		timer.unref?.();
		try {
			child = spawn(probe.file, [...probe.args], {
				cwd: folder,
				stdio: ["ignore", "ignore", "pipe"],
				windowsHide: true,
			});
		} catch (error) {
			done({ ok: false, reason: classify(error) });
			return;
		}
		let stderr = "";
		child.stderr?.on("data", (chunk) => {
			if (stderr.length < 2_000) stderr += String(chunk);
		});
		child.on("error", (error) => done({ ok: false, reason: classify(error) }));
		child.on("close", (code) =>
			done(
				code === 0
					? { ok: true }
					: { ok: false, reason: classify({ message: stderr }) },
			),
		);
	});
}

/**
 * The notice for a just-picked (or saved) folder: null when it opens, else the
 * short line and its tooltip. A folder chosen in the native dialog normally
 * opens (the dialog grants access); a saved path may not.
 */
export async function folderAccessNotice(
	folder: string,
	check: (folder: string) => Promise<FolderAccess> = checkFolderAccess,
): Promise<{ readonly message: string; readonly detail: string } | null> {
	const access = await check(folder);
	if (access.ok || access.reason === "missing") return null;
	return { message: FOLDER_ACCESS_MESSAGE, detail: FOLDER_ACCESS_DETAIL };
}

function classify(error: unknown): "denied" | "missing" {
	const text = `${(error as { code?: string })?.code ?? ""} ${
		(error as { message?: string })?.message ?? ""
	}`;
	return /ENOENT|No such file|not a directory/i.test(text)
		? "missing"
		: "denied";
}

function withinBound(
	work: Promise<FolderAccess>,
	timeoutMs: number,
): Promise<FolderAccess> {
	return new Promise((resolve) => {
		const timer = setTimeout(
			() => resolve({ ok: false, reason: "timeout" }),
			timeoutMs,
		);
		timer.unref?.();
		void work.then((result) => {
			clearTimeout(timer);
			resolve(result);
		});
	});
}
