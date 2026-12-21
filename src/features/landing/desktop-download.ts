/**
 * Where the desktop app's Mac installer is downloaded from: the permanent
 * address /download/mac, which redirects to the newest version's DMG (the
 * version the update feed names, src/domain/desktop-latest.ts). Nothing here
 * is bumped for a release.
 */
export const DESKTOP_MAC_DOWNLOAD_PATH = "/download/mac";
export const DESKTOP_MAC_DOWNLOAD_URL = "https://ytimesy.com/download/mac";

const REPOSITORY = "https://github.com/y-times-y/ytimesy";

export const DESKTOP_RELEASES_URL = `${REPOSITORY}/releases`;
