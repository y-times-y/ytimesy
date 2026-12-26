/**
 * "Move to Applications?" on a Mac. An app opened straight from the download
 * window runs on a read-only disk, and macOS runs one opened from Downloads as
 * a read-only copy (App Translocation): neither can ever be replaced by an
 * update. The app asks once per version, before its first window, and moves
 * itself (Electron's moveToApplicationsFolder, which opens the new copy).
 *
 * Decided here with everything injected; main.ts gives it Electron.
 */
import fs from "node:fs";
import path from "node:path";

export const INSTALLED_APP = "/Applications/ytimesy.app";

/** ".../ytimesy.app/Contents/MacOS/ytimesy" -> ".../ytimesy.app" */
export const bundleOf = (exe: string) => path.resolve(exe, "..", "..", "..");

/** Whether the app sits where nothing can replace it (a permission can be asked for; a read-only disk cannot). */
export function cannotReplaceItself(
	bundle: string,
	access: (folder: string) => void = (folder) =>
		fs.accessSync(folder, fs.constants.W_OK),
) {
	if (bundle.includes("/AppTranslocation/")) return true;
	try {
		access(path.dirname(bundle));
		return false;
	} catch (error) {
		return (error as { code?: string } | null)?.code === "EROFS";
	}
}

/** The version's numbers; a release comes after all its betas. */
function rank(version: string) {
	const [release = "", beta] = version.split("-", 2);
	return [
		...release.split(".").map(Number),
		beta === undefined
			? Number.POSITIVE_INFINITY
			: Number(beta.match(/\d+/)?.[0] ?? 0),
	];
}

export function isNewer(version: string, than: string) {
	const [a, b] = [rank(version), rank(than)];
	for (let i = 0; i < Math.max(a.length, b.length); i++) {
		const [x, y] = [a[i] ?? 0, b[i] ?? 0];
		if (x !== y) return x > y;
	}
	return false;
}

/** "leaving": another copy opens and this one quits, so starting up stops here. */
export async function offerMove(input: {
	readonly platform: NodeJS.Platform;
	readonly packaged: boolean;
	readonly exe: string;
	readonly version: string;
	/** Started hidden with the computer, or a driven run: nobody is there to answer. */
	readonly quiet: boolean;
	/** The version "Not Now" was said to. */
	readonly declined: string | null;
	readonly decline: (version: string) => void;
	readonly access?: (folder: string) => void;
	readonly installedVersion: () => Promise<string | null>;
	readonly ask: () => Promise<boolean>;
	/** false: the person cancelled the system's password prompt. */
	readonly move: () => boolean;
	readonly openInstalled: () => void;
	readonly failed: () => Promise<void>;
}): Promise<"leaving" | "stay"> {
	if (input.platform !== "darwin" || !input.packaged || input.quiet)
		return "stay";
	if (!cannotReplaceItself(bundleOf(input.exe), input.access)) return "stay";
	// Installed already, and the download was opened again: use the installed one.
	const installed = await input.installedVersion();
	if (installed && !isNewer(input.version, installed)) {
		input.openInstalled();
		return "leaving";
	}
	if (input.declined === input.version) return "stay";
	if (!(await input.ask())) {
		input.decline(input.version);
		return "stay";
	}
	try {
		return input.move() ? "leaving" : "stay";
	} catch {
		await input.failed();
		return "stay";
	}
}
