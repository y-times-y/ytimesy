import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

/**
 * The Claude runner box's tool server (src/server/claude-box-tools/), bundled
 * for Node by scripts/build-claude-box-tools.ts. Builds for Workers inline the
 * file here (scripts/guest-program-assets.ts builds it first); in development
 * it is read from the checkout. The version (its hash) names its copy on each
 * box, so a box receives each build once.
 */
let bundle: { source: string; version: string } | undefined;

export function claudeBoxToolsBundle(): { source: string; version: string } {
	if (!bundle) {
		let source: string;
		try {
			source = readFileSync(
				new URL("../../../.ytimesy/claude-box-tools.mjs", import.meta.url),
				"utf8",
			);
		} catch {
			// The desktop's CommonJS bundle has no import.meta.url and no such
			// file: the cloud's Claude Code turns never run there, so this is
			// only reached by a mistake, and says so.
			throw new Error(
				"The Claude runner's tool server is not part of this build.",
			);
		}
		bundle = {
			source,
			version: createHash("sha256").update(source).digest("hex").slice(0, 32),
		};
	}
	return bundle;
}
