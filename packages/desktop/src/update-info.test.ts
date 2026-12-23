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
	updateInfoProblems(text: string, assets?: readonly string[]): string[];
};
const { writeUpdateInfo, updateInfoProblems } = (await import(script)) as Info;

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

it("reports a folder with no zip instead of writing a feed that names nothing", () => {
	const dir = folder({ "readme.txt": "x" });
	expect(writeUpdateInfo(dir)).toBe("no-zip");
	expect(fs.existsSync(path.join(dir, "latest-mac.yml"))).toBe(false);
});

const v = "0.2.0-beta.11";
const both = [
	`ytimesy-${v}-mac-x64.zip`,
	`ytimesy-${v}-mac-arm64.zip`,
	`ytimesy-${v}-mac-x64.dmg`,
	`ytimesy-${v}-mac-arm64.dmg`,
];

it("lists both builds in one feed, zips first, in electron-builder's order", () => {
	const dir = folder(Object.fromEntries(both.map((name) => [name, name])));
	expect(writeUpdateInfo(dir)).toBe("written");
	const text = fs.readFileSync(path.join(dir, "latest-mac.yml"), "utf8");
	expect([...text.matchAll(/ url: (.+)$/gm)].map((m) => m[1])).toEqual(both);
	expect(text).toContain(`version: ${v}\n`);
	expect(updateInfoProblems(text, both)).toEqual([]);
});

const feed = (names: readonly string[], base = "") =>
	`version: ${v}\nfiles:\n${names.map((n) => `  - url: ${base}${n}\n    sha512: x\n    size: 1\n`).join("")}path: ${names[0]}\n`;

it("a feed that would strand one kind of Mac is not released", () => {
	const without = (part: string) => both.filter((n) => !n.includes(part));
	expect(updateInfoProblems(feed(without("arm64")))).not.toEqual([]);
	expect(updateInfoProblems(feed(without("x64")))).not.toEqual([]);
	expect(updateInfoProblems(feed(without(".zip")))).not.toEqual([]);
	expect(updateInfoProblems(feed(without("arm64.dmg")))).not.toEqual([]);
	expect(updateInfoProblems("version: 1.0.0\n")).not.toEqual([]);
});

it("a feed that names a file the release does not have is not released", () => {
	const base = `https://github.com/o/r/releases/download/desktop-v${v}/`;
	expect(updateInfoProblems(feed(both, base), both)).toEqual([]);
	expect(updateInfoProblems(feed(both, base), both.slice(1)).join()).toContain(
		both[0],
	);
});

it("an older universal release can still be promoted (a rollback)", () => {
	const universal = [
		"ytimesy-0.2.0-beta.10-mac-universal.zip",
		"ytimesy-0.2.0-beta.10-mac-universal.dmg",
	];
	expect(
		updateInfoProblems(feed(universal).replace(v, "0.2.0-beta.10"), universal),
	).toEqual([]);
});
