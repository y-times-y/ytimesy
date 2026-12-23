// Writes the macOS update feed file (latest-mac.yml) beside the installers when
// electron-builder did not (the CI build of 0.2.0-beta.1 produced the zip and
// the DMG but no feed file, so the draft release had nothing to point at).
// Plain JavaScript like desktop-release-notes.mjs: the release job has no
// node_modules. Never replaces a file electron-builder wrote.
//
//   node scripts/desktop-update-info.mjs packages/desktop/release
//   node scripts/desktop-update-info.mjs --check latest-mac.yml [assets.txt]
//
// `--check` refuses a feed that would strand a Mac: it must name an arm64 and an
// x64 zip and DMG (or, for a release made before the split, the universal pair),
// each of them among the release's files when assets.txt (one name a line) is given.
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

const ZIP = /^ytimesy-(.+)-mac-(x64|arm64|universal)\.zip$/;
// electron-builder's order; an app picks its own by name, not by place.
const BUILDS = ["universal", "x64", "arm64"];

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
	const zips = BUILDS.flatMap((build) =>
		names.filter((name) => name.match(ZIP)?.[2] === build),
	);
	if (!zips.length) return "no-zip";
	const version = zips[0].match(ZIP)[1];
	const dmgs = zips
		.map((name) => name.replace(/\.zip$/, ".dmg"))
		.filter((name) => names.includes(name));
	const files = [...zips, ...dmgs].map((name) =>
		describe(path.join(dir, name)),
	);
	writeFileSync(
		target,
		updateInfoYaml({ version, files, releaseDate: now.toISOString() }),
	);
	return "written";
}

/** What is wrong with a feed file; nothing when every Mac finds its build in it. */
export function updateInfoProblems(text, assets) {
	const version = text.match(/^version:\s*['"]?([^\s'"]+)/m)?.[1];
	if (!version) return ["it names no version"];
	const named = [...text.matchAll(/^\s*-?\s*url:\s*(\S+)\s*$/gm)].map((match) =>
		path.basename(match[1]),
	);
	const has = (build, ext) =>
		named.includes(`ytimesy-${version}-mac-${build}.${ext}`);
	const universal = has("universal", "zip") && has("universal", "dmg");
	const problems = [];
	if (!universal)
		for (const build of ["arm64", "x64"])
			for (const ext of ["zip", "dmg"])
				if (!has(build, ext)) problems.push(`it has no ${build} ${ext}`);
	if (assets)
		for (const name of named)
			if (!assets.includes(name)) problems.push(`the release has no ${name}`);
	return problems;
}

const isMain =
	process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain && process.argv[2] === "--check") {
	const [file, list] = process.argv.slice(3);
	if (!file) {
		console.error("Usage: desktop-update-info.mjs --check <file> [assets]");
		process.exit(2);
	}
	const problems = updateInfoProblems(
		readFileSync(file, "utf8"),
		list ? readFileSync(list, "utf8").split("\n").filter(Boolean) : undefined,
	);
	for (const problem of problems) console.error(`${file}: ${problem}`);
	if (problems.length) process.exit(1);
	console.log(`${file}: every Mac finds its build`);
} else if (isMain) {
	const dir = process.argv[2];
	if (!dir) {
		console.error("Usage: desktop-update-info.mjs <release folder>");
		process.exit(2);
	}
	const outcome = writeUpdateInfo(dir);
	console.log(`latest-mac.yml: ${outcome}`);
	if (outcome === "no-zip") process.exit(1);
}
