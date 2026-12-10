import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

// The script is plain JavaScript (the release job has no node_modules).
const script = path.resolve(
	import.meta.dirname,
	"../../../scripts/desktop-update-info.mjs",
);
type Info = {
	writeUpdateInfo(dir: string, now?: Date): "kept" | "written" | "no-zip";
};
const { writeUpdateInfo } = (await import(script)) as Info;

function folder(files: Record<string, string>) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-update-info-"));
	for (const [name, text] of Object.entries(files))
		fs.writeFileSync(path.join(dir, name), text);
	return dir;
}
const sha = (text: string) =>
	createHash("sha512").update(text).digest("base64");

it("writes electron-builder's feed file for a universal zip and DMG when it is missing", () => {
	const dir = folder({
		"ytimesy-0.2.0-beta.1-mac-universal.zip": "zip-bytes",
		"ytimesy-0.2.0-beta.1-mac-universal.dmg": "dmg-bytes",
	});
	const now = new Date("2026-12-10T06:47:11.999Z");
	expect(writeUpdateInfo(dir, now)).toBe("written");
	expect(fs.readFileSync(path.join(dir, "latest-mac.yml"), "utf8")).toBe(
		[
			"version: 0.2.0-beta.1",
			"files:",
			"  - url: ytimesy-0.2.0-beta.1-mac-universal.zip",
			`    sha512: ${sha("zip-bytes")}`,
			"    size: 9",
			"  - url: ytimesy-0.2.0-beta.1-mac-universal.dmg",
			`    sha512: ${sha("dmg-bytes")}`,
			"    size: 9",
			"path: ytimesy-0.2.0-beta.1-mac-universal.zip",
			`sha512: ${sha("zip-bytes")}`,
			"releaseDate: '2026-12-10T06:47:11.999Z'",
			"",
		].join("\n"),
	);
});

it("never replaces a feed file electron-builder wrote", () => {
	const dir = folder({
		"ytimesy-1.0.0-mac-universal.zip": "z",
		"latest-mac.yml": "version: 1.0.0\n",
	});
	expect(writeUpdateInfo(dir)).toBe("kept");
	expect(fs.readFileSync(path.join(dir, "latest-mac.yml"), "utf8")).toBe(
		"version: 1.0.0\n",
	);
});

it("reports a folder with no universal zip instead of writing a feed that names nothing", () => {
	const dir = folder({ "readme.txt": "x" });
	expect(writeUpdateInfo(dir)).toBe("no-zip");
	expect(fs.existsSync(path.join(dir, "latest-mac.yml"))).toBe(false);
});
