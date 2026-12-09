import fs from "node:fs";

/**
 * Debug only: when YTIMESY_DEBUG_BROWSER names a file, a turn's steps are appended to it (bounded,
 * never message text). Off by default; used to find where a real turn spends its time.
 */
let bytes = 0;
export function debugStep(step: string, extra: Record<string, unknown> = {}) {
	const file = process.env.YTIMESY_DEBUG_BROWSER;
	if (!file) return;
	const line = `${JSON.stringify({ at: new Date().toISOString(), step, ...extra })}\n`;
	bytes += line.length;
	if (bytes > 1_000_000) return;
	try {
		fs.appendFileSync(file, line);
	} catch {
		// Not written: debugging only.
	}
}
