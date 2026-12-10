// Writes the macOS update feed file (latest-mac.yml) beside the installers when
// electron-builder did not (the CI build of 0.2.0-beta.1 produced the zip and
// the DMG but no feed file, so the draft release had nothing to point at).
// Plain JavaScript like desktop-release-notes.mjs: the release job has no
// node_modules. Never replaces a file electron-builder wrote.
//
//   node scripts/desktop-update-info.mjs packages/desktop/release
//
// The format is electron-builder's own: the zip is what the app downloads, the
// DMG is listed beside it, each with its sha512 (base64) and size.
import { createHash } from "node:crypto";
import {
	existsSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ZIP = /^ytimesy-(.+)-mac-universal\.zip$/;

export function updateInfoYaml({ version, files, releaseDate }) {
	const entries = files
		.map(
			(file) =>
				`  - url: ${file.name}\n    sha512: ${file.sha512}\n    size: ${file.size}\n`,
		)
		.join("");
	const zip = files.find((file) => file.name.endsWith(".zip"));
	if (!zip) throw new Error("No zip to point the update file at.");
	return `version: ${version}\nfiles:\n${entries}path: ${zip.name}\nsha512: ${zip.sha512}\nreleaseDate: '${releaseDate}'\n`;
}

function describe(file) {
	return {
		name: path.basename(file),
		sha512: createHash("sha512").update(readFileSync(file)).digest("base64"),
		size: statSync(file).size,
	};
}

/** Writes latest-mac.yml in `dir` unless it is there; returns what happened. */
export function writeUpdateInfo(dir, now = new Date()) {
	const target = path.join(dir, "latest-mac.yml");
	if (existsSync(target)) return "kept";
	const names = readdirSync(dir);
	const zipName = names.find((name) => ZIP.test(name));
	if (!zipName) return "no-zip";
	const version = zipName.match(ZIP)[1];
	const dmgName = zipName.replace(/\.zip$/, ".dmg");
	const files = [zipName, ...(names.includes(dmgName) ? [dmgName] : [])].map(
		(name) => describe(path.join(dir, name)),
	);
	writeFileSync(
		target,
		updateInfoYaml({ version, files, releaseDate: now.toISOString() }),
	);
	return "written";
}

const isMain =
	process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
	const dir = process.argv[2];
	if (!dir) {
		console.error("Usage: desktop-update-info.mjs <release folder>");
		process.exit(2);
	}
	const outcome = writeUpdateInfo(dir);
	console.log(`latest-mac.yml: ${outcome}`);
	if (outcome === "no-zip") process.exit(1);
}
