import { EventEmitter } from "node:events";
import fs from "node:fs";
import Module, { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { macFeedFits } from "./updates";

/**
 * Which zip a Mac takes from the feed, answered by electron-updater itself:
 * its own feed parser and its own MacUpdater.doDownloadUpdate, stopped at the
 * download. The feed is the one scripts/desktop-update-info.mjs writes from a
 * release folder (electron-builder's format).
 *
 * YTIMESY_ELECTRON_UPDATER points it at another version's folder.
 */
const HERE = import.meta.dirname;
const UPDATER =
	process.env.YTIMESY_ELECTRON_UPDATER ??
	path.resolve(HERE, "../node_modules/electron-updater");
const installed = fs.existsSync(UPDATER);
const { writeUpdateInfo } = (await import(
	path.resolve(HERE, "../../../scripts/desktop-update-info.mjs")
)) as { writeUpdateInfo(dir: string): string };

const TWO = ["mac-arm64", "mac-x64"];
const UNIVERSAL = ["mac-universal"];

function feed(version: string, builds: readonly string[]) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-feed-"));
	for (const build of builds)
		for (const ext of ["zip", "dmg"])
			fs.writeFileSync(
				path.join(dir, `ytimesy-${version}-${build}.${ext}`),
				`${build}.${ext}`,
			);
	expect(writeUpdateInfo(dir)).toBe("written");
	const text = fs
		.readFileSync(path.join(dir, "latest-mac.yml"), "utf8")
		// As the release workflow's "Point the update files at this release" does.
		.replace(
			/^(\s*-?\s*url: |path: )([^h].*)$/gm,
			`$1https://github.com/y-times-y/ytimesy/releases/download/desktop-v${version}/$2`,
		);
	fs.rmSync(dir, { recursive: true, force: true });
	return text;
}

type Machine = {
	/** What `uname -a` and sysctl.proc_translated say. */
	readonly cpu: "arm64" | "x64";
	/** The running app's own architecture (x64 on an arm64 Mac is Rosetta). */
	readonly process: "arm64" | "x64";
	/** Neither uname nor sysctl can be run (a broken PATH). */
	readonly blind?: boolean;
};

const undo: (() => void)[] = [];
afterEach(() => {
	for (const restore of undo.splice(0)) restore();
});

async function chosen(text: string, machine: Machine): Promise<string> {
	const require = createRequire(path.join(UPDATER, "package.json"));
	const native = Object.assign(new EventEmitter(), {
		setFeedURL() {},
		checkForUpdates() {},
		quitAndInstall() {},
	});
	const loader = Module as unknown as {
		_load(request: string, ...rest: unknown[]): unknown;
	};
	const load = loader._load;
	loader._load = function (request, ...rest) {
		if (request === "electron") return { autoUpdater: native };
		if (request === "child_process")
			return {
				...(load.call(this, request, ...rest) as object),
				execFileSync(file: string) {
					if (machine.blind) throw new Error("not found");
					if (file === "uname")
						return machine.cpu === "arm64"
							? `Darwin mac 25.5.0 Darwin Kernel Version 25.5.0: root:xnu/RELEASE_ARM64_T6041 ${machine.process === "x64" ? "x86_64" : "arm64"}`
							: "Darwin mac 23.6.0 Darwin Kernel Version 23.6.0: root:xnu/RELEASE_X86_64 x86_64";
					return `sysctl.proc_translated: ${machine.cpu === "arm64" && machine.process === "x64" ? 1 : 0}\n`;
				},
			};
		return load.call(this, request, ...rest);
	};
	undo.push(() => {
		loader._load = load;
	});
	const arch = Object.getOwnPropertyDescriptor(process, "arch");
	Object.defineProperty(process, "arch", {
		...arch,
		value: machine.process,
	});
	undo.push(() => {
		if (arch) Object.defineProperty(process, "arch", arch);
	});
	for (const file of Object.keys(require.cache))
		if (file.includes("electron-updater")) delete require.cache[file];
	const { MacUpdater } = require("./out/MacUpdater.js");
	const {
		parseUpdateInfo,
		resolveFiles,
	} = require("./out/providers/Provider.js");
	const info = parseUpdateInfo(
		text,
		"latest-mac.yml",
		new URL("https://x.test"),
	);
	let taken = "";
	const updater = Object.create(MacUpdater.prototype);
	Object.assign(updater, {
		_logger: { info() {}, warn() {}, debug() {} },
		executeDownload(options: { fileInfo: { url: URL } }) {
			taken = path.basename(options.fileInfo.url.pathname);
			return Promise.resolve([]);
		},
	});
	await updater.doDownloadUpdate({
		updateInfoAndProvider: {
			info,
			provider: {
				resolveFiles: (value: unknown) =>
					resolveFiles(
						value,
						new URL(
							"https://github.com/y-times-y/ytimesy/releases/download/desktop-beta/",
						),
					),
			},
		},
	});
	for (const restore of undo.splice(0)) restore();
	return taken;
}

const SILICON: Machine = { cpu: "arm64", process: "arm64" };
const ROSETTA: Machine = { cpu: "arm64", process: "x64" };
const INTEL: Machine = { cpu: "x64", process: "x64" };

describe.skipIf(!installed)("the zip a Mac takes from the feed", () => {
	const split = feed("0.2.0-beta.11", TWO);
	const older = feed("0.2.0-beta.10", UNIVERSAL);

	it("Apple silicon takes the arm64 zip, from a universal app or an arm64 one", async () => {
		expect(await chosen(split, SILICON)).toBe(
			"ytimesy-0.2.0-beta.11-mac-arm64.zip",
		);
	});

	it("an app running under Rosetta on Apple silicon goes to the arm64 zip too", async () => {
		expect(await chosen(split, ROSETTA)).toBe(
			"ytimesy-0.2.0-beta.11-mac-arm64.zip",
		);
	});

	it("Intel takes the x64 zip, never the arm64 one", async () => {
		expect(await chosen(split, INTEL)).toBe(
			"ytimesy-0.2.0-beta.11-mac-x64.zip",
		);
	});

	it("an arm64 app stays on arm64 even when the computer cannot be asked", async () => {
		expect(await chosen(split, { ...SILICON, blind: true })).toBe(
			"ytimesy-0.2.0-beta.11-mac-arm64.zip",
		);
	});

	it("a rollback to an older universal release works from every build", async () => {
		for (const machine of [SILICON, ROSETTA, INTEL])
			expect(await chosen(older, machine)).toBe(
				"ytimesy-0.2.0-beta.10-mac-universal.zip",
			);
	});

	// electron-updater itself would take it: hence the app's own check below
	// and the release check (scripts/desktop-update-info.mjs --check).
	it("a feed that forgot the arm64 zip would hand Apple silicon the x64 one", async () => {
		expect(await chosen(feed("0.2.0-beta.11", ["mac-x64"]), SILICON)).toBe(
			"ytimesy-0.2.0-beta.11-mac-x64.zip",
		);
	});
});

describe("an app refuses a feed with no build for it", () => {
	const files = (...builds: string[]) =>
		builds.flatMap((build) => [
			{ url: `https://x.test/ytimesy-1.0.0-${build}.zip` },
			{ url: `https://x.test/ytimesy-1.0.0-${build}.dmg` },
		]);
	it("arm64 never takes an x64-only feed, Intel never an arm64-only one", () => {
		expect(macFeedFits(files("mac-x64"), "arm64")).toBe(false);
		expect(macFeedFits(files("mac-arm64"), "x64")).toBe(false);
	});
	it("both take their own build and a universal one", () => {
		for (const arch of ["arm64", "x64"]) {
			expect(macFeedFits(files(...TWO), arch)).toBe(true);
			expect(macFeedFits(files(...UNIVERSAL), arch)).toBe(true);
		}
		// An app under Rosetta may move to the arm64 build of a two-build feed.
		expect(macFeedFits(files("mac-x64"), "x64")).toBe(true);
	});
	it("a feed that lists no files is left to the updater", () => {
		expect(macFeedFits(undefined, "arm64")).toBe(true);
		expect(macFeedFits([], "arm64")).toBe(true);
	});
});
