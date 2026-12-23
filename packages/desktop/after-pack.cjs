// electron-builder's afterPack hook: runs after the app is laid out and before
// it is signed.
//
// - npm's node-pty package has its macOS `spawn-helper` without the executable
//   bit, and without it every terminal fails to start (posix_spawnp failed).
//   Set it on every copy in the packed app.
// - A macOS app for one CPU keeps only that CPU's code: the two helpers are
//   built for both (browser-tools/build.sh, computer-tools/build.sh) and
//   node-pty ships both. Smaller to download, and macOS checks an update faster.
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

/** electron-builder's Arch numbers, with lipo's name for each. */
const CPUS = { 1: ["x64", "x86_64"], 3: ["arm64", "arm64"] };
/** The app's own native helpers, in its Resources. */
const NATIVE_HELPERS = [
	"browser-tools/ytimesy-browser-tools",
	"computer-tools/ytimesy Computer Tools.app/Contents/MacOS/ytimesy-computer-tools",
];

function helpers(folder, found = []) {
	let entries;
	try {
		entries = fs.readdirSync(folder, { withFileTypes: true });
	} catch {
		return found;
	}
	for (const entry of entries) {
		const full = path.join(folder, entry.name);
		if (entry.isDirectory()) helpers(full, found);
		else if (entry.name === "spawn-helper" && full.includes("node-pty"))
			found.push(full);
	}
	return found;
}

const lipo = (...args) =>
	execFileSync("/usr/bin/lipo", args, { encoding: "utf8" }).trim();

/** Leaves `resources` (an app's Contents/Resources) with one CPU's code. */
function keepOneCpu(resources, arch, run = lipo) {
	const [name, cpu] = CPUS[arch];
	for (const relative of NATIVE_HELPERS) {
		const file = path.join(resources, relative);
		const has = run("-archs", file).split(/\s+/);
		if (!has.includes(cpu)) throw new Error(`${relative} has no ${cpu} code.`);
		if (has.length === 1) continue;
		const thin = `${file}.thin`;
		run(file, "-thin", cpu, "-output", thin);
		fs.chmodSync(thin, fs.statSync(file).mode);
		fs.renameSync(thin, file);
	}
	const prebuilds = path.join(
		resources,
		"app.asar.unpacked/node_modules/node-pty/prebuilds",
	);
	const own = `darwin-${name}`;
	const folders = fs.readdirSync(prebuilds);
	if (!folders.includes(own)) throw new Error(`node-pty has no ${own} binary.`);
	for (const folder of folders)
		if (folder !== own)
			fs.rmSync(path.join(prebuilds, folder), { recursive: true });
}

exports.default = async function afterPack(context) {
	if (context.electronPlatformName === "darwin" && CPUS[context.arch])
		keepOneCpu(
			path.join(
				context.appOutDir,
				`${context.packager.appInfo.productFilename}.app`,
				"Contents/Resources",
			),
			context.arch,
		);
	for (const helper of helpers(context.appOutDir)) fs.chmodSync(helper, 0o755);
};
exports.helpers = helpers;
exports.keepOneCpu = keepOneCpu;
