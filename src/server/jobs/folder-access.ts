import { spawn } from "node:child_process";
import fs from "node:fs";
import {
	FOLDER_ACCESS_DETAIL,
	FOLDER_ACCESS_MESSAGE,
	type FolderAccess,
} from "../../domain/folder-access";

/** How long a folder may take to open before a permission prompt is suspected. */
export const FOLDER_ACCESS_TIMEOUT_MS = 5_000;
/** How long a folder may take when the computer is what is slow. */
export const FOLDER_SLOW_MS = 30_000;

/** Folders this process has opened. A later silence there is a busy computer: a refusal answers at once. */
const opened = new Set<string>();
export const folderOpenedBefore = (folder: string) => opened.has(folder);

/**
 * Whether this process can open a folder, within a bound. A folder behind the
 * macOS privacy prompt makes the first read wait for the person's answer; the
 * probe runs in a child that is killed at the bound, so nothing here (or in
 * the turn that asked) waits for it. Content-free: only the folder is
 * touched, nothing is read from it.
 *
 * Silence alone is no proof of a prompt: a computer short of memory can take
 * longer than the bound. A folder opened before, or a computer that is as slow
 * with a folder no permission guards, gets more time, and is then called slow.
 */
export function checkFolderAccess(
	folder: string,
	options: {
		readonly timeoutMs?: number;
		readonly slowMs?: number;
		/** A test's stand-in for the probe command (run with the folder as its cwd). */
		readonly probe?: {
			readonly file: string;
			readonly args: readonly string[];
		};
		/** A test's stand-in for the look at a folder no permission guards. */
		readonly control?: {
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
	const slowMs = Math.max(options.slowMs ?? FOLDER_SLOW_MS, timeoutMs);
	const control = options.control ?? { file: "/bin/ls", args: ["-d", "/"] };
	const probe = options.probe ?? { file: "/bin/ls", args: ["-A", "."] };
	return new Promise((resolve) => {
		let settled = false;
		let child: ReturnType<typeof spawn> | undefined;
		let other: ReturnType<typeof spawn> | undefined;
		const done = (result: FolderAccess) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			for (const process of [child, other])
				try {
					process?.kill("SIGKILL");
				} catch {
					// Already gone.
				}
			if (result.ok) opened.add(folder);
			resolve(result);
		};
		const after = (ms: number, action: () => void) => {
			clearTimeout(timer);
			timer = setTimeout(action, ms);
			timer.unref?.();
		};
		let timer: ReturnType<typeof setTimeout> | undefined;
		after(timeoutMs, () => {
			after(slowMs - timeoutMs, () => done({ ok: false, reason: "slow" }));
			if (opened.has(folder)) return;
			// The computer answers elsewhere: this folder alone is waiting, on the person.
			const answered = () => {
				if (!settled)
					after(Math.min(timeoutMs, 1_000), () =>
						done({ ok: false, reason: "timeout" }),
					);
			};
			try {
				other = spawn(control.file, [...control.args], {
					cwd: "/",
					stdio: "ignore",
					windowsHide: true,
				});
				other.on("error", answered);
				other.on("close", answered);
			} catch {
				answered();
			}
		});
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
	if (access.ok || access.reason === "missing" || access.reason === "slow")
		return null;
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
