/**
 * The cheap look at the coding agents' session files: which exist, how big
 * they are and when they were last written. Only directory listings and file
 * stats under the known session places; no file is opened. Asynchronous, a
 * few stats at a time, so the app's own work is never held up.
 */
import fsp from "node:fs/promises";
import path from "node:path";
import type { WatchTarget } from "../../../../src/local-sessions/roots.ts";
import { type FileIndex, type FileSig, pathKey } from "./session-sync-core.ts";

/** File stats in flight at once. */
const STATS_AT_ONCE = 24;
/** A place with more files than this is read no further (a runaway folder never stalls the check). */
const MAX_FILES = 50_000;

type Fs = Pick<typeof fsp, "readdir" | "stat">;

export async function snapshotTargets(
	targets: readonly WatchTarget[],
	files: Fs = fsp,
): Promise<FileIndex> {
	const index: Record<string, FileSig> = {};
	let total = 0;
	const found: string[] = [];

	async function walk(
		dir: string,
		depth: number,
		accept: (name: string) => boolean,
	) {
		let entries: import("node:fs").Dirent[];
		try {
			entries = (await files.readdir(dir, {
				withFileTypes: true,
			})) as import("node:fs").Dirent[];
		} catch {
			return;
		}
		const below: Promise<void>[] = [];
		for (const entry of entries) {
			if (total >= MAX_FILES) return;
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				if (depth > 0) below.push(walk(full, depth - 1, accept));
			} else if (accept(entry.name)) {
				found.push(full);
				total++;
			}
		}
		await Promise.all(below);
	}

	for (const target of targets) {
		if (target.kind === "dir")
			await walk(target.dir, target.depth, target.accept);
		else found.push(target.file);
	}

	let next = 0;
	const worker = async () => {
		for (let at = next++; at < found.length; at = next++) {
			const file = found[at] as string;
			try {
				const stat = await files.stat(file);
				if (stat.isFile()) index[pathKey(file)] = [stat.mtimeMs, stat.size];
			} catch {
				// Gone between the listing and the stat: not there.
			}
		}
	};
	await Promise.all(
		Array.from({ length: Math.min(STATS_AT_ONCE, found.length) }, worker),
	);
	return index;
}
