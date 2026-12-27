import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";

const PACKAGE = path.resolve(import.meta.dirname, "..");
const { keepOneCpu } = createRequire(import.meta.url)(
	path.join(PACKAGE, "after-pack.cjs"),
) as {
	keepOneCpu(
		resources: string,
		arch: number,
		run: (...args: string[]) => string,
	): void;
};
const builder = fs.readFileSync(
	path.join(PACKAGE, "electron-builder.yml"),
	"utf8",
);
const workflow = fs.readFileSync(
	path.join(PACKAGE, "../../.github/workflows/desktop.yml"),
	"utf8",
);
const BROWSER = "browser-tools/ytimesy-browser-tools";
const COMPUTER =
	"computer-tools/ytimesy Computer Tools.app/Contents/MacOS/ytimesy-computer-tools";
const PREBUILDS = "app.asar.unpacked/node_modules/node-pty/prebuilds";

function resources() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-pack-"));
	for (const file of [
		BROWSER,
		COMPUTER,
		`${PREBUILDS}/darwin-arm64/pty.node`,
		`${PREBUILDS}/darwin-x64/pty.node`,
	]) {
		fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
		fs.writeFileSync(path.join(dir, file), "both", { mode: 0o755 });
	}
	return dir;
}
const lipo = (archs: string) =>
	vi.fn((...args: string[]) => {
		if (args[0] === "-archs") return archs;
		fs.writeFileSync(args[4] as string, args[2] as string);
		return "";
	});

// Packs the Mac app: never on Windows.
it.skipIf(process.platform === "win32")(
	"each macOS app keeps only its own CPU's helpers and terminal binary",
	() => {
		for (const [arch, cpu, own] of [
			[3, "arm64", "darwin-arm64"],
			[1, "x86_64", "darwin-x64"],
		] as const) {
			const dir = resources();
			keepOneCpu(dir, arch, lipo("x86_64 arm64"));
			for (const file of [BROWSER, COMPUTER]) {
				expect(fs.readFileSync(path.join(dir, file), "utf8")).toBe(cpu);
				expect(fs.statSync(path.join(dir, file)).mode & 0o111).toBe(0o111);
			}
			expect(fs.readdirSync(path.join(dir, PREBUILDS))).toEqual([own]);
			fs.rmSync(dir, { recursive: true });
		}
	},
);

it("a helper built for the other CPU only stops the build", () => {
	const dir = resources();
	expect(() => keepOneCpu(dir, 1, lipo("arm64"))).toThrow(/no x86_64 code/);
	fs.rmSync(dir, { recursive: true });
});

it("builds a dmg and a zip for each CPU, named so the updater tells them apart", () => {
	expect(builder.match(/arch: \[arm64, x64\]/g)).toHaveLength(2);
	expect(builder).toMatch(
		/^artifactName: ytimesy-\$\{version\}-\$\{os\}-\$\{arch\}\.\$\{ext\}$/m,
	);
	expect(builder).toMatch(
		/^ {2}artifactName: ytimesy-\$\{version\}-mac-\$\{arch\}\.\$\{ext\}$/m,
	);
	expect(builder).not.toContain("x64ArchFiles");
});

it("no feed is drafted or promoted without a build for every Mac", () => {
	const job = (name: string) =>
		workflow.slice(workflow.search(new RegExp(`^  ${name}:`, "m")));
	for (const name of ["draft-release", "promote"])
		expect(job(name).split(/^ {2}\S.*:$/m)[1], name).toMatch(
			/desktop-update-info\.mjs --check/,
		);
	// Both apps are started, not only the machine's own.
	expect(workflow).toContain("release/mac-arm64/ytimesy.app");
	expect(workflow).toContain("release/mac/ytimesy.app");
});
