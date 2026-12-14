/**
 * A TEST copy of the packaged app: the release build (electron-builder's app
 * with its asar, fuses and esbuild bundles, byte for byte), copied into a
 * throwaway folder and marked with dev-hooks.ts TEST_COPY_FILE in its
 * resources, so the development hooks that hide its window and answer its
 * native dialogs open in this copy only. The journeys run it with
 * E2E_APP=<the printed executable> (harness.ts), and the release smoke
 * (scripts/desktop-release-smoke.ts) runs one too.
 *
 *   node --import tsx packages/desktop/e2e/packaged.ts <ytimesy.app | release .zip> --out <dir>
 *
 * The release itself is never changed: the mark goes into the copy. On macOS
 * the copy is signed again ad hoc (adding a file breaks the bundle's seal);
 * a Developer ID signature is not needed to run it.
 */
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { TEST_COPY_FILE } from "../src/dev-hooks.ts";

/** The program to start: inside a macOS bundle, Contents/MacOS/<name>; elsewhere the executable itself. */
export function appExecutable(
	app: string,
	platform: NodeJS.Platform = process.platform,
) {
	if (platform === "darwin" && app.endsWith(".app"))
		return join(app, "Contents/MacOS", basename(app, ".app"));
	return app;
}

/** The resources folder (where app.asar is) of a bundle or an unpacked app's folder. */
function resourcesOf(bundle: string) {
	return bundle.endsWith(".app")
		? join(bundle, "Contents/Resources")
		: join(bundle, "resources");
}

function findApp(dir: string): string | undefined {
	for (const entry of readdirSync(dir)) {
		const full = join(dir, entry);
		if (entry.endsWith(".app") && statSync(full).isDirectory()) return full;
	}
	return undefined;
}

export type TestCopy = {
	/** The copied bundle (macOS) or unpacked folder. */
	readonly bundle: string;
	/** The program the harness starts. */
	readonly executable: string;
};

/**
 * Copies a packaged app (a macOS .app, a release .zip of one, or an unpacked
 * folder on Windows and Linux) into `out` and marks the copy as a test copy.
 */
export function prepareTestCopy(input: {
	source: string;
	out: string;
	/** macOS: sign the copy again ad hoc (default on macOS). */
	sign?: boolean;
}): TestCopy {
	const source = resolve(input.source);
	const out = resolve(input.out);
	rmSync(out, { recursive: true, force: true });
	mkdirSync(out, { recursive: true });
	let bundle: string;
	if (source.endsWith(".zip")) {
		// ditto keeps the bundle's symlinks and modes (the frameworks need them).
		execFileSync("ditto", ["-x", "-k", source, out]);
		const found = findApp(out);
		if (!found) throw new Error(`No .app in ${source}`);
		bundle = found;
	} else if (source.endsWith(".app")) {
		if (!existsSync(join(source, "Contents")))
			throw new Error(`No macOS app at ${source}`);
		bundle = join(out, basename(source));
		execFileSync(process.platform === "darwin" ? "ditto" : "cp", [
			...(process.platform === "darwin" ? [] : ["-a"]),
			source,
			bundle,
		]);
	} else {
		if (!existsSync(join(source, "resources", "app.asar")))
			throw new Error(`No packaged app (resources/app.asar) in ${source}`);
		bundle = join(out, basename(source));
		execFileSync("cp", ["-a", source, bundle]);
	}
	writeFileSync(
		join(resourcesOf(bundle), TEST_COPY_FILE),
		"A test copy of the packaged app (packages/desktop/e2e/packaged.ts): its development hooks are on. Never ship this file.\n",
	);
	if ((input.sign ?? process.platform === "darwin") && bundle.endsWith(".app"))
		execFileSync("codesign", ["--force", "--deep", "--sign", "-", bundle], {
			stdio: "ignore",
		});
	const executable = bundle.endsWith(".app")
		? appExecutable(bundle)
		: join(
				bundle,
				readdirSync(bundle).find((name) =>
					/^ytimesy(-desktop)?(\.exe)?$/.test(name),
				) ?? "ytimesy",
			);
	if (!existsSync(executable))
		throw new Error(`The copy has no program at ${executable}`);
	return { bundle, executable };
}

/** Whether a program is a marked test copy (the harness refuses an unmarked packaged app: its hooks are closed). */
export function isTestCopy(executable: string) {
	const app = executable.match(/^(.*\.app)\/Contents\/MacOS\/[^/]+$/)?.[1];
	const resources = app
		? join(app, "Contents/Resources")
		: join(executable, "..", "resources");
	return existsSync(join(resources, TEST_COPY_FILE));
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const { values, positionals } = parseArgs({
		allowPositionals: true,
		options: { out: { type: "string" } },
	});
	const source = positionals[0];
	if (!source || !values.out)
		throw new Error(
			"Usage: packaged.ts <ytimesy.app | release .zip | unpacked folder> --out <dir>",
		);
	const copy = prepareTestCopy({ source, out: values.out });
	console.log(copy.executable);
}
