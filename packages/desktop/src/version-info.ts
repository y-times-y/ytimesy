/**
 * What the app says about its own version (docs/desktop-versioning.md): the
 * version from package.json (stamped by the release from its tag), the
 * channel it follows and the commit it was built from (stamped by build.mjs).
 * Shown in the app menu's About panel, in Settings and in diagnostics.
 */

import {
	desktopChannelName,
	desktopVersionLine,
	shownDesktopVersion,
} from "../../../src/domain/desktop-version.ts";

declare const __YTIMESY_COMMIT__: string | undefined;

/** The commit this build came from (short), or `dev` for a run from the sources. */
export const BUILD_COMMIT: string =
	typeof __YTIMESY_COMMIT__ === "string" && __YTIMESY_COMMIT__
		? __YTIMESY_COMMIT__
		: "dev";

export type AppVersionInfo = {
	readonly version: string;
	readonly channel: "stable" | "beta";
	readonly commit: string;
	/** macOS: whether the build is signed with a Developer ID (null: not checked here). */
	readonly signed: boolean | null;
};

/** The copyable line (desktopVersionLine). */
export const versionLine: (info: AppVersionInfo) => string = desktopVersionLine;

/** The options of Electron's About panel (the macOS app menu's "About ytimesy"). */
export function aboutPanelOptions(info: AppVersionInfo) {
	return {
		applicationName: "ytimesy",
		applicationVersion: shownDesktopVersion(info.version, info.channel),
		// Shown after the version in parentheses on macOS: the build.
		version:
			info.channel === "stable" && info.version.includes("-")
				? info.commit
				: `${desktopChannelName(info.channel)} ${info.commit}`,
		copyright: "ytimesy",
	};
}

/** Whether a `codesign -dvv` report names a Developer ID signature (ad-hoc and unsigned builds do not). */
export function isDeveloperIdSignature(report: string): boolean {
	return /Authority=Developer ID Application:/.test(report);
}
