import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
	DESKTOP_MAC_DMG_URL,
	DESKTOP_RELEASE_URL,
	DESKTOP_RELEASES_URL,
	DESKTOP_VERSION,
} from "./desktop-download";

const changelog = readFileSync(
	new URL("../../../packages/desktop/CHANGELOG.md", import.meta.url),
	"utf8",
);
const installerName = readFileSync(
	new URL("../../../packages/desktop/electron-builder.yml", import.meta.url),
	"utf8",
).match(/^dmg:\s*\n\s+artifactName: (.+)$/m)?.[1];

it("names the newest released version of the desktop app, so a release that forgets the site fails here", () => {
	const newest = changelog.match(/^##\s+\[([^\]\s]+)\]/m)?.[1];
	// An open Unreleased section sits above the newest release.
	const released = [...changelog.matchAll(/^##\s+\[([^\]\s]+)\]/gm)]
		.map((match) => match[1])
		.find((version) => version !== "Unreleased");
	expect(newest).toBeTruthy();
	expect(DESKTOP_VERSION).toBe(released);
});

it("links the installer the release workflow publishes (the DMG's own name from electron-builder)", () => {
	expect(installerName).toBe("ytimesy-${version}-mac-universal.${ext}");
	expect(DESKTOP_MAC_DMG_URL).toBe(
		`https://github.com/y-times-y/ytimesy/releases/download/desktop-v${DESKTOP_VERSION}/ytimesy-${DESKTOP_VERSION}-mac-universal.dmg`,
	);
});

it("sends the release page and the list of releases to this repository's GitHub", () => {
	expect(DESKTOP_RELEASE_URL).toBe(
		`https://github.com/y-times-y/ytimesy/releases/tag/desktop-v${DESKTOP_VERSION}`,
	);
	expect(DESKTOP_RELEASES_URL).toBe(
		"https://github.com/y-times-y/ytimesy/releases",
	);
});

it("is the link the README offers too, so the README cannot name an older installer", () => {
	const readme = readFileSync(
		new URL("../../../README.md", import.meta.url),
		"utf8",
	);
	expect(readme).toContain(DESKTOP_MAC_DMG_URL);
	// No other desktop version's installer is linked.
	const links = readme.match(/desktop-v[0-9][^/\s)]*/g) ?? [];
	expect(new Set(links)).toEqual(new Set([`desktop-v${DESKTOP_VERSION}`]));
});
