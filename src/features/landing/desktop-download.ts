/**
 * Where the desktop app's Mac installers are downloaded from: the permanent
 * addresses /download/mac (Apple silicon) and /download/mac-intel, which
 * redirect to the newest version's DMG (the files the update feed names,
 * src/domain/desktop-latest.ts). A browser cannot tell the two kinds of Mac
 * apart, so nothing here guesses. Nothing here is bumped for a release.
 */
export const DESKTOP_MAC_DOWNLOAD_PATH = "/download/mac";
export const DESKTOP_INTEL_MAC_DOWNLOAD_PATH = "/download/mac-intel";
export const ANDROID_DOWNLOAD_PATH = "/download/android";
export const IOS_DOWNLOAD_PATH = "/download/ios";
export const DESKTOP_MAC_DOWNLOAD_URL = "https://ytimesy.com/download/mac";

/**
 * Only the redirect's fallback, used while the feed cannot be read: a version
 * known to exist, with a universal installer (0.2.0-beta.10 or older), which
 * every Mac can open. It may lag behind the newest release.
 */
export const DESKTOP_VERSION = "0.2.0-beta.3";

const REPOSITORY = "https://github.com/y-times-y/ytimesy";

export const DESKTOP_RELEASES_URL = `${REPOSITORY}/releases`;
