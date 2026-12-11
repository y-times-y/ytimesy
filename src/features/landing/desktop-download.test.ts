import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { macDmgUrl } from "#/domain/desktop-latest";
import {
	DESKTOP_MAC_DOWNLOAD_PATH,
	DESKTOP_MAC_DOWNLOAD_URL,
	DESKTOP_RELEASES_URL,
	DESKTOP_VERSION,
} from "./desktop-download";

const installerName = readFileSync(
	new URL("../../../packages/desktop/electron-builder.yml", import.meta.url),
	"utf8",
).match(/^dmg:\s*\n\s+artifactName: (.+)$/m)?.[1];
const changelog = readFileSync(
	new URL("../../../packages/desktop/CHANGELOG.md", import.meta.url),
	"utf8",
);

it("offers one permanent address for the Mac installer, the same on the site and in the README", () => {
	expect(DESKTOP_MAC_DOWNLOAD_PATH).toBe("/download/mac");
	expect(DESKTOP_MAC_DOWNLOAD_URL).toBe("https://ytimesy.com/download/mac");
	const readme = readFileSync(
		new URL("../../../README.md", import.meta.url),
		"utf8",
	);
	expect(readme).toContain(DESKTOP_MAC_DOWNLOAD_URL);
	// No installer of a particular version is linked: nothing to bump per release.
	expect(readme.match(/desktop-v[0-9][^/\s)]*/g) ?? []).toEqual([]);
});

it("redirects to the installer the release workflow publishes (the DMG's own name from electron-builder)", () => {
	expect(installerName).toBe("ytimesy-${version}-mac-universal.${ext}");
	expect(macDmgUrl("1.2.3")).toBe(
		`${DESKTOP_RELEASES_URL}/download/desktop-v1.2.3/ytimesy-1.2.3-mac-universal.dmg`,
	);
});

it("falls back to a version that was really released (it may lag, it must exist)", () => {
	const released = [...changelog.matchAll(/^##\s+\[([^\]\s]+)\]/gm)].map(
		(match) => match[1],
	);
	expect(released).toContain(DESKTOP_VERSION);
});
