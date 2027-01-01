import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { macDmgFromFeed, universalDmgUrl } from "#/domain/desktop-latest";
import {
	ANDROID_DOWNLOAD_PATH,
	DESKTOP_INTEL_MAC_DOWNLOAD_PATH,
	DESKTOP_MAC_DOWNLOAD_PATH,
	DESKTOP_MAC_DOWNLOAD_URL,
	DESKTOP_RELEASES_URL,
	DESKTOP_VERSION,
} from "./desktop-download";
import { DownloadPage } from "./download-page";

vi.mock("./app-preview", () => ({ AppPreview: () => null }));
vi.mock("./sign-up-link", () => ({ SignUp: () => null }));
vi.mock("./landing-page", () => ({
	LandingHeader: () => null,
	SiteFooter: () => null,
}));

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

it("redirects to the installers the release workflow publishes (the DMG's own name from electron-builder)", () => {
	expect(installerName).toMatch(
		/^ytimesy-\$\{version\}-mac-\$\{arch\}\.\$\{ext\}$/,
	);
	const url = (arch: string) =>
		`${DESKTOP_RELEASES_URL}/download/desktop-v1.2.3/ytimesy-1.2.3-mac-${arch}.dmg`;
	const feed = `version: 1.2.3\nfiles:\n  - url: ${url("x64")}\n  - url: ${url("arm64")}\n`;
	for (const arch of ["arm64", "x64"] as const)
		expect(macDmgFromFeed(feed, arch)).toBe(url(arch));
});

it("the page and every README offer Apple silicon first and an Intel Mac beside it", () => {
	const html = renderToStaticMarkup(DownloadPage());
	const silicon = html.indexOf(`href="${DESKTOP_MAC_DOWNLOAD_PATH}"`);
	const intel = html.indexOf(`href="${DESKTOP_INTEL_MAC_DOWNLOAD_PATH}"`);
	expect(silicon).toBeGreaterThan(0);
	expect(intel).toBeGreaterThan(silicon);
	expect(html).toContain("Intel Mac");
	expect(html).toContain("Apple silicon");
	expect(html).not.toMatch(/beta/i);
	for (const file of ["", ".ja", ".ko", ".pt-BR", ".zh-CN"]) {
		const readme = readFileSync(
			new URL(`../../../README${file}.md`, import.meta.url),
			"utf8",
		);
		// The page, not the new address: the README is on GitHub before the site is deployed.
		expect(readme, file).toMatch(
			/Intel[^\]]*\]\(https:\/\/ytimesy\.com\/download\)/,
		);
		expect(readme, file).not.toContain("Install now");
		// The download carries no "beta" label, in any language.
		expect(
			readme.split("\n").find((line) => line.includes("/download/mac")),
			file,
		).not.toMatch(/beta|ベータ|베타|测试版/i);
	}
});

it("falls back to a version that was really released (it may lag, it must exist)", () => {
	const released = [...changelog.matchAll(/^##\s+\[([^\]\s]+)\]/gm)].map(
		(match) => match[1],
	);
	expect(released).toContain(DESKTOP_VERSION);
	// Released before the split: its one file is the universal one.
	expect(DESKTOP_VERSION).toMatch(/^0\.2\.0-beta\.(?:[1-9]|10)$/);
	expect(universalDmgUrl(DESKTOP_VERSION)).toMatch(/-mac-universal\.dmg$/);
});

it("the page offers the Android app too", () => {
	expect(ANDROID_DOWNLOAD_PATH).toBe("/download/android");
	expect(renderToStaticMarkup(DownloadPage())).toContain(
		`href="${ANDROID_DOWNLOAD_PATH}"`,
	);
});
