/**
 * Where the desktop app's Mac installer is downloaded from. One place to bump
 * when a desktop version is released (desktop-download.test.ts fails until the
 * version here is the changelog's newest release). The installer is the DMG the
 * release workflow attaches to the GitHub release desktop-v<version>.
 */
export const DESKTOP_VERSION = "0.2.0-beta.2";

const REPOSITORY = "https://github.com/y-times-y/ytimesy";

export const DESKTOP_RELEASES_URL = `${REPOSITORY}/releases`;
export const DESKTOP_RELEASE_URL = `${DESKTOP_RELEASES_URL}/tag/desktop-v${DESKTOP_VERSION}`;
/** One file for Apple silicon and Intel Macs. */
export const DESKTOP_MAC_DMG_URL = `${DESKTOP_RELEASES_URL}/download/desktop-v${DESKTOP_VERSION}/ytimesy-${DESKTOP_VERSION}-mac-universal.dmg`;
