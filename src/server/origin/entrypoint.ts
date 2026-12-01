import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Whether this module is the file node was started with. Compares real paths:
 * the origin runs as `node /opt/ytimesy/current/origin.mjs`, and `current` is a
 * symlink to the release directory, so `import.meta.url` (already resolved) and
 * `process.argv[1]` (as given) differ in text while naming the same file. A plain
 * string comparison treated that as "imported, not run": the process started,
 * did nothing and exited 0, in a loop (2026-12-01 first boot).
 */
export function runsAsEntrypoint(
	moduleUrl: string,
	argv1: string | undefined,
): boolean {
	if (!argv1) return false;
	try {
		return realpathSync(argv1) === realpathSync(fileURLToPath(moduleUrl));
	} catch {
		return false;
	}
}
