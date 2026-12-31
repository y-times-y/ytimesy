import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
	HELPER_APP_NAME,
	HELPER_EXECUTABLE,
	helperAppPath,
	helperJobPlist,
} from "./launchd.ts";

const PACKAGE = path.join(
	path.dirname(fileURLToPath(import.meta.url)),
	"..",
	"..",
);
const builder = fs.readFileSync(
	path.join(PACKAGE, "electron-builder.yml"),
	"utf8",
);
const workflow = fs.readFileSync(
	path.join(PACKAGE, "..", "..", ".github", "workflows", "desktop.yml"),
	"utf8",
);

/** The text of one top-level section of the builder file ("mac:", "win:", "linux:"). */
function section(name: string): string {
	const start = builder.search(new RegExp(`^${name}:`, "m"));
	if (start < 0) return "";
	const rest = builder.slice(start + name.length + 1);
	const end = rest.search(/^\S/m);
	return end < 0 ? rest : rest.slice(0, end);
}

describe("packaging of the computer helper", () => {
	it("is part of the macOS build only", () => {
		expect(section("mac")).toContain(
			"computer-tools/build/ytimesy Computer Tools.app",
		);
		expect(section("mac")).toContain("extraResources");
		expect(section("win")).not.toContain("computer-tools");
		expect(section("linux")).not.toContain("computer-tools");
		// Nothing at the top level (which every system would use) names it.
		const topLevel = builder.replace(section("mac"), "");
		expect(topLevel).not.toContain("Computer Tools");
	});

	it("is built before the installers on macOS, and only there", () => {
		expect(workflow).toMatch(/computer-tools\/build\.sh/);
		expect(workflow).toMatch(/runner\.os == 'macOS'/);
	});

	it.skipIf(process.platform === "win32")(
		"is found where the installed app and the sources keep it, on a Mac only",
		() => {
			const exists = (target: string) =>
				target.endsWith(
					`${HELPER_APP_NAME}/Contents/MacOS/${HELPER_EXECUTABLE}`,
				);
			expect(
				helperAppPath({
					platform: "darwin",
					resourcesPath: "/Applications/ytimesy.app/Contents/Resources",
					packaged: true,
					sourceDir: "/src/desktop",
					exists,
				}),
			).toBe(
				`/Applications/ytimesy.app/Contents/Resources/computer-tools/${HELPER_APP_NAME}`,
			);
			expect(
				helperAppPath({
					platform: "darwin",
					resourcesPath: undefined,
					packaged: false,
					sourceDir: "/src/desktop",
					exists,
				}),
			).toBe(`/src/desktop/computer-tools/build/${HELPER_APP_NAME}`);
			for (const platform of ["win32", "linux"] as const)
				expect(
					helperAppPath({
						platform,
						resourcesPath: "/r",
						packaged: true,
						sourceDir: "/s",
						exists: () => true,
					}),
				).toBeNull();
			// Not built: not found, so the feature says it is not part of this build.
			expect(
				helperAppPath({
					platform: "darwin",
					resourcesPath: "/r",
					packaged: true,
					sourceDir: "/s",
					exists: () => false,
				}),
			).toBeNull();
		},
	);

	it("starts the helper as its own launchd job in the person's GUI session", () => {
		const plist = helperJobPlist({
			label: "com.ytimesy.computer-tools.session.x",
			executable: "/A & B/<helper>",
			stdin: "/tmp/in",
			stdout: "/tmp/out",
			stderr: "/tmp/err",
		});
		expect(plist).toContain(
			"<key>LimitLoadToSessionType</key><string>Aqua</string>",
		);
		expect(plist).toContain(
			"<key>StandardInPath</key><string>/tmp/in</string>",
		);
		// Paths are escaped, never injected.
		expect(plist).toContain("/A &amp; B/&lt;helper&gt;");
		expect(plist).not.toContain("<helper>");
	});
});

describe("the helper's source", () => {
	const dir = path.join(PACKAGE, "computer-tools");
	const read = (file: string) => fs.readFileSync(path.join(dir, file), "utf8");

	it("has no network code and no telemetry", () => {
		for (const file of ["main.go", "mac_contract.go", "native_darwin.m"]) {
			const source = read(file);
			expect(source, file).not.toMatch(
				/net\/http|http\.Client|NSURLSession|NSURLConnection|posthog|telemetry/i,
			);
		}
		const mod = read("go.mod");
		expect(mod).not.toMatch(/posthog|telemetry/i);
	});

	it("refuses system-wide keys and typing into password fields", () => {
		expect(read("main.go")).toContain(
			"system-wide key presses are not allowed",
		);
		expect(read("native_darwin.m")).toMatch(/if \(target == 0\) return -3;/);
		expect(read("main.go")).toContain(
			"typing into a password field is not allowed",
		);
	});

	it("keeps the upstream license and says where the code came from", () => {
		expect(read("LICENSE")).toContain("MIT License");
		expect(read("NOTICE.md")).toMatch(
			/b0e2ba7c0372904e563dde9f326f653304cda100/,
		);
	});

	it("is named for us, with its own bundle id", () => {
		const plist = read("Info.plist");
		expect(plist).toContain("com.ytimesy.computer-tools");
		expect(plist).toContain("ytimesy Computer Tools");
	});
});
