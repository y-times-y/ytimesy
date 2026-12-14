import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { TEST_COPY_FILE } from "../src/dev-hooks.ts";
import { appExecutable, prepareTestCopy } from "./packaged.ts";

const root = mkdtempSync(join(tmpdir(), "ytimesy-test-copy-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A stand-in for the release's macOS app: the bundle layout electron-builder makes. */
function fakeApp(dir: string) {
	const app = join(dir, "ytimesy.app");
	mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
	mkdirSync(join(app, "Contents/Resources"), { recursive: true });
	writeFileSync(join(app, "Contents/MacOS/ytimesy"), "#!/bin/sh\n", {
		mode: 0o755,
	});
	writeFileSync(join(app, "Contents/Resources/app.asar"), "asar");
	return app;
}

describe.runIf(process.platform === "darwin")("the packaged test copy", () => {
	test("copies a release app, marks the copy and leaves the release untouched", () => {
		const release = fakeApp(join(root, "release"));
		const copy = prepareTestCopy({
			source: release,
			out: join(root, "copy"),
			sign: false,
		});
		expect(copy.executable).toBe(
			join(root, "copy/ytimesy.app/Contents/MacOS/ytimesy"),
		);
		expect(
			existsSync(
				join(root, "copy/ytimesy.app/Contents/Resources", TEST_COPY_FILE),
			),
		).toBe(true);
		expect(
			readFileSync(
				join(root, "copy/ytimesy.app/Contents/Resources/app.asar"),
				"utf8",
			),
		).toBe("asar");
		expect(
			existsSync(join(release, "Contents/Resources", TEST_COPY_FILE)),
		).toBe(false);
	});

	test("unpacks the release zip (what auto-update ships) into the copy", () => {
		const staging = join(root, "zip-src");
		fakeApp(staging);
		const zip = join(root, "ytimesy-1.0.0-mac-universal.zip");
		execFileSync("ditto", [
			"-c",
			"-k",
			"--keepParent",
			join(staging, "ytimesy.app"),
			zip,
		]);
		const copy = prepareTestCopy({
			source: zip,
			out: join(root, "zip-copy"),
			sign: false,
		});
		expect(existsSync(copy.executable)).toBe(true);
		expect(
			existsSync(join(copy.bundle, "Contents/Resources", TEST_COPY_FILE)),
		).toBe(true);
	});

	test("refuses a folder that is not an app", () => {
		const empty = join(root, "nothing");
		mkdirSync(empty, { recursive: true });
		expect(() =>
			prepareTestCopy({ source: empty, out: join(root, "x"), sign: false }),
		).toThrow(/No .*app/);
	});
});

test("finds the executable inside a macOS bundle and accepts an executable as it is", () => {
	expect(appExecutable("/a/ytimesy.app", "darwin")).toBe(
		"/a/ytimesy.app/Contents/MacOS/ytimesy",
	);
	expect(appExecutable("/a/linux-unpacked/ytimesy", "linux")).toBe(
		"/a/linux-unpacked/ytimesy",
	);
});
