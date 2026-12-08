// Prints one version's section of packages/desktop/CHANGELOG.md, for the
// release workflow's draft release notes (docs/desktop-versioning.md).
//
//   node scripts/desktop-release-notes.mjs 0.2.0-beta.1
//
// The argument may be a tag name (`desktop-v0.2.0-beta.1`) or a bare version.
// A version with no section prints nothing and exits 1, so the workflow keeps
// its fallback text. No dependencies: the draft-release job has no checkout of
// node_modules.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The version from a tag name or a bare version. */
export function versionOf(argument) {
	return String(argument ?? "")
		.trim()
		.replace(/^desktop-v/, "")
		.replace(/^v/, "");
}

/**
 * The section whose heading is `## [<version>]` or `## <version>` (a date or
 * other words after it are fine), without the heading, trimmed; null when
 * there is none or it is empty.
 */
export function releaseNotes(markdown, version) {
	const wanted = versionOf(version);
	if (!wanted) return null;
	const lines = markdown.split("\n");
	const heading = (line) => /^##\s+/.test(line);
	const named = (line) => {
		const match = line.match(/^##\s+\[?([^\]\s]+)\]?/);
		return match?.[1] === wanted;
	};
	const start = lines.findIndex((line) => heading(line) && named(line));
	if (start < 0) return null;
	let end = lines.length;
	for (let i = start + 1; i < lines.length; i++) {
		if (heading(lines[i])) {
			end = i;
			break;
		}
	}
	const body = lines
		.slice(start + 1, end)
		.join("\n")
		.trim();
	return body || null;
}

const isMain =
	process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
	const file = new URL("../packages/desktop/CHANGELOG.md", import.meta.url);
	let markdown = "";
	try {
		markdown = readFileSync(file, "utf8");
	} catch {
		process.exit(1);
	}
	const notes = releaseNotes(markdown, process.argv[2]);
	if (!notes) process.exit(1);
	process.stdout.write(`${notes}\n`);
}
