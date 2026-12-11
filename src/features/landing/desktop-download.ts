/**
 * Where the desktop app's Mac installer is downloaded from: the permanent
 * address /download/mac, which redirects to the newest version's DMG (the
 * version the update feed names, src/domain/desktop-latest.ts). Nothing here
 * is bumped for a release.
 */
export const DESKTOP_MAC_DOWNLOAD_PATH = "/download/mac";
export const DESKTOP_MAC_DOWNLOAD_URL = "https://ytimesy.com/download/mac";

/**
 * Only the redirect's fallback, used while the feed cannot be read: a version
 * known to exist. It may lag behind the newest release.
 */
export const DESKTOP_VERSION = "0.2.0-beta.3";

const REPOSITORY = "https://github.com/y-times-y/ytimesy";

export const DESKTOP_RELEASES_URL = `${REPOSITORY}/releases`;
