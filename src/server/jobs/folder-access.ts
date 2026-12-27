import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
	FOLDER_ACCESS_DETAIL,
	FOLDER_ACCESS_MESSAGE,
	FOLDER_LOOK_CODES,
	FOLDER_STOPPED_DETAIL,
	FOLDER_STOPPED_MESSAGE,
	type FolderAccess,
	type FolderCheck,
	type FolderLookCode,
} from "../../domain/folder-access";
import { noteFolderCheck } from "./local-failure-sink";

/** How long a folder may take to open before a permission prompt is suspected. */
export const FOLDER_ACCESS_TIMEOUT_MS = 5_000;
/** How long a folder may take when the computer is what is slow. */
export const FOLDER_SLOW_MS = 30_000;

/** Folders this process has opened. A later silence there is a busy computer: a refusal answers at once. */
const opened = new Set<string>();
export const folderOpenedBefore = (folder: string) => opened.has(folder);

/** How long this process's own look, and the pause before the retry, may take. */
const LOOK_TIMEOUT_MS = 2_000;
const RETRY_DELAY_MS = 150;

type Command = { readonly file: string; readonly args: readonly string[] };
type FolderAccessOptions = {
	readonly timeoutMs?: number;
	readonly slowMs?: number;
	/** A test's stand-in for the probe command (run with the folder as its cwd). */
	readonly probe?: Command;
	/** A test's stand-in for the look at a folder no permission guards. */
	readonly control?: Command;
	/** A test's stand-in for this process opening the folder itself. */
	readonly look?: (folder: string) => Promise<unknown>;
};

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
 *
 * Nor is one failure proof of a refusal: a child can fail to start, or die, on
 * a folder that opens fine. After one, this process opens the folder itself,
 * then the probe runs again; any success is enough, and only a refusal two
 * looks agree on is called one.
 */
export async function checkFolderAccess(
	folder: string,
	options: FolderAccessOptions = {},
): Promise<FolderAccess> {
	const started = Date.now();
	const openedBefore = opened.has(folder);
	const timeoutMs = options.timeoutMs ?? FOLDER_ACCESS_TIMEOUT_MS;
	const slowMs = Math.max(options.slowMs ?? FOLDER_SLOW_MS, timeoutMs);
	const inProcess = (ms: number) =>
		lookWithin((options.look ?? openHere)(folder), ms);
	const useProbe = process.platform !== "win32" || Boolean(options.probe);
	const finish = (
		access: FolderAccess,
		looks: Pick<FolderCheck, "probe" | "look" | "retry">,
	) => {
		if (access.ok) opened.add(folder);
		noteFolderCheck({
			outcome: access.ok ? "opened" : access.reason,
			...looks,
			openedBefore,
			ms: Date.now() - started,
		});
		return access;
	};

	const first = useProbe
		? await probeFolder(folder, options, timeoutMs, slowMs)
		: await inProcess(timeoutMs);
	if (first === "ok") {
		opened.add(folder);
		return { ok: true };
	}
	if (isMissing(first)) return { ok: false, reason: "missing" };
	const firstLook = useProbe ? { probe: first } : { look: first };
	if (first === "timeout" || first === "slow")
		return finish({ ok: false, reason: first }, firstLook);

	const codes: FolderLookCode[] = [first];
	let looks: Pick<FolderCheck, "probe" | "look" | "retry"> = firstLook;
	if (useProbe) {
		const look = await inProcess(Math.min(LOOK_TIMEOUT_MS, timeoutMs));
		looks = { ...looks, look };
		if (look === "ok") return finish({ ok: true }, looks);
		codes.push(look);
	}
	await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
	const retry = useProbe
		? await probeFolder(
				folder,
				options,
				timeoutMs,
				// Both probes together stay near the one slow bound.
				Math.max(timeoutMs, slowMs - (Date.now() - started)),
			)
		: await inProcess(timeoutMs);
	looks = { ...looks, retry };
	if (retry === "ok") return finish({ ok: true }, looks);
	codes.push(retry);
	return finish(
		{ ok: false, reason: reasonOf(codes, retry, openedBefore) },
		looks,
	);
}

function reasonOf(
	codes: readonly FolderLookCode[],
	last: FolderLookCode,
	openedBefore: boolean,
): Exclude<FolderAccess, { ok: true }>["reason"] {
	if (codes.filter(isRefusal).length > 1)
		return openedBefore ? "stopped" : "denied";
	if (isMissing(last)) return "missing";
	return last === "timeout" || last === "slow" ? last : "failed";
}

const isRefusal = (code: FolderLookCode) =>
	code === "EPERM" || code === "EACCES";
const isMissing = (code: FolderLookCode) =>
	code === "ENOENT" || code === "ENOTDIR";

/** Opens the folder and goes into it, in this process; reads at most one name. */
async function openHere(folder: string) {
	const directory = await fs.promises.opendir(folder);
	try {
		await directory.read();
	} finally {
		await directory.close();
	}
	await fs.promises.stat(`${folder}${path.sep}.`);
}

function lookWithin(work: Promise<unknown>, ms: number) {
	return new Promise<FolderLookCode>((resolve) => {
		const timer = setTimeout(() => resolve("timeout"), ms);
		timer.unref?.();
		const done = (code: FolderLookCode) => {
			clearTimeout(timer);
			resolve(code);
		};
		work.then(
			() => done("ok"),
			(error) => done(codeOf(error)),
		);
	});
}

/** One look from a child process, killed at its bound. */
function probeFolder(
	folder: string,
	options: FolderAccessOptions,
	timeoutMs: number,
	slowMs: number,
): Promise<FolderLookCode> {
	const control = options.control ?? { file: "/bin/ls", args: ["-d", "/"] };
	const probe = options.probe ?? { file: "/bin/ls", args: ["-A", "."] };
	return new Promise((resolve) => {
		let settled = false;
		let child: ReturnType<typeof spawn> | undefined;
		let other: ReturnType<typeof spawn> | undefined;
		const done = (code: FolderLookCode) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			for (const process of [child, other])
				try {
					process?.kill("SIGKILL");
				} catch {
					// Already gone.
				}
			resolve(code);
		};
		const after = (ms: number, action: () => void) => {
			clearTimeout(timer);
			timer = setTimeout(action, ms);
			timer.unref?.();
		};
		let timer: ReturnType<typeof setTimeout> | undefined;
		after(timeoutMs, () => {
			after(slowMs - timeoutMs, () => done("slow"));
			if (opened.has(folder)) return;
			// The computer answers elsewhere: this folder alone is waiting, on the person.
			const answered = () => {
				if (!settled) after(Math.min(timeoutMs, 1_000), () => done("timeout"));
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
				// The codes are read from the command's words: always the plain ones.
				env: { ...process.env, LC_ALL: "C" },
				stdio: ["ignore", "ignore", "pipe"],
				windowsHide: true,
			});
		} catch (error) {
			done(codeOf(error));
			return;
		}
		let stderr = "";
		child.stderr?.on("data", (chunk) => {
			if (stderr.length < 2_000) stderr += String(chunk);
		});
		child.on("error", (error) => done(codeOf(error)));
		child.on("close", (code, signal) =>
			done(code === 0 ? "ok" : signal ? "signal" : codeOf({ message: stderr })),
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
	if (access.ok) return null;
	if (access.reason === "stopped")
		return { message: FOLDER_STOPPED_MESSAGE, detail: FOLDER_STOPPED_DETAIL };
	// Anything else is no permission problem: the send looks again and says so.
	if (access.reason !== "denied" && access.reason !== "timeout") return null;
	return { message: FOLDER_ACCESS_MESSAGE, detail: FOLDER_ACCESS_DETAIL };
}

/** What the system says for each code, when only a command's words are there. */
const CODE_WORDS: readonly (readonly [RegExp, FolderLookCode])[] = [
	[/Operation not permitted/i, "EPERM"],
	[/Permission denied/i, "EACCES"],
	[/No such file/i, "ENOENT"],
	[/Not a directory/i, "ENOTDIR"],
	[/Resource temporarily unavailable/i, "EAGAIN"],
	[/Too many open files in system/i, "ENFILE"],
	[/Too many open files/i, "EMFILE"],
	[/Bad file descriptor/i, "EBADF"],
	[/Cannot allocate memory/i, "ENOMEM"],
	[/Input\/output error/i, "EIO"],
];

function codeOf(error: unknown): FolderLookCode {
	const { code, message } = (error ?? {}) as {
		code?: unknown;
		message?: unknown;
	};
	if (typeof code === "string")
		return FOLDER_LOOK_CODES.find((known) => known === code) ?? "unknown";
	const words = String(message ?? "");
	return CODE_WORDS.find(([pattern]) => pattern.test(words))?.[1] ?? "unknown";
}
