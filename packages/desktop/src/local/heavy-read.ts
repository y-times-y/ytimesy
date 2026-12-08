/**
 * Whether reading a session may hold gigabytes: a large compressed rollout is
 * decompressed whole into memory, and a transcript of hundreds of megabytes is
 * streamed but still builds a large thread. The reader pool runs one such read
 * at a time, in a process that is ended after it. A database location (several
 * sessions share one) says nothing about one session's size.
 */
import fs from "node:fs";
import type { SessionRef } from "../../../../src/local-sessions/types.ts";

export const HEAVY_READ_BYTES = 100 * 1024 * 1024;
/** A compressed rollout is decompressed whole: several times its size in memory. */
export const HEAVY_COMPRESSED_BYTES = 32 * 1024 * 1024;

export function isHeavyRead(ref: Pick<SessionRef, "location">): boolean {
	const file = ref.location;
	if (/\.(db|vscdb|sqlite3?)$/i.test(file)) return false;
	try {
		const stat = fs.statSync(file);
		return (
			stat.isFile() &&
			stat.size >=
				(file.endsWith(".zst") ? HEAVY_COMPRESSED_BYTES : HEAVY_READ_BYTES)
		);
	} catch {
		return false;
	}
}
