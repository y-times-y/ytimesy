/**
 * The newest desktop version, read from the update feed the installed apps
 * read (the `desktop-stable` release's latest-mac.yml, which the release
 * workflow's promote step writes). ytimesy.com/download/mac redirects to that
 * version's installer, so no page, README or constant is bumped per release.
 */
const REPOSITORY = "https://github.com/y-times-y/ytimesy";

export const DESKTOP_FEED_URL = `${REPOSITORY}/releases/download/desktop-stable/latest-mac.yml`;

/** The feed file's version, or null when it is not a plain version (it goes into a URL). */
export function feedVersion(feed: string): string | null {
	const found = feed.match(/^version:\s*['"]?([^\s'"]+)['"]?\s*$/m)?.[1];
	return found && /^[0-9][0-9A-Za-z.-]{0,40}$/.test(found) ? found : null;
}

/** One file for Apple silicon and Intel Macs, on the version's GitHub release. */
export function macDmgUrl(version: string) {
	return `${REPOSITORY}/releases/download/desktop-v${version}/ytimesy-${version}-mac-universal.dmg`;
}

const KEEP_MS = 5 * 60_000;
const RETRY_MS = 30_000;

/**
 * Answers the newest version: the feed's, kept five minutes; when the feed
 * cannot be read, the last one read, else `fallback` (and it asks again soon).
 */
export function latestDesktopResolver(input: {
	readonly fetch: (url: string) => Promise<Response>;
	readonly now: () => number;
	/** Answered only while the feed has never been read; null when there is none. */
	readonly fallback: string | null;
}) {
	let known: string | null = null;
	let askAgainAt = Number.NEGATIVE_INFINITY;
	return async function latest(): Promise<string | null> {
		const now = input.now();
		if (now < askAgainAt) return known ?? input.fallback;
		try {
			const response = await input.fetch(DESKTOP_FEED_URL);
			const version = response.ok ? feedVersion(await response.text()) : null;
			if (!version) throw new Error("no version in the feed");
			known = version;
			askAgainAt = now + KEEP_MS;
		} catch {
			askAgainAt = now + RETRY_MS;
		}
		return known ?? input.fallback;
	};
}
