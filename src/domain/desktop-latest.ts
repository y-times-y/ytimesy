/**
 * The newest desktop version, read from the update feed the installed apps
 * read (the `desktop-stable` release's latest-mac.yml, which the release
 * workflow's promote step writes). ytimesy.com/download/mac (Apple silicon) and
 * /download/mac-intel redirect to the installers that file names, so no page,
 * README or constant is bumped per release and no link names a missing file: a
 * release before the split (0.2.0-beta.10 and older) has one universal
 * installer, which both addresses then give.
 */
const REPOSITORY = "https://github.com/y-times-y/ytimesy";

export const DESKTOP_FEED_URL = `${REPOSITORY}/releases/download/desktop-stable/latest-mac.yml`;

/** The feed file's version, or null when it is not a plain version (it goes into a URL). */
export function feedVersion(feed: string): string | null {
	const found = feed.match(/^version:\s*['"]?([^\s'"]+)['"]?\s*$/m)?.[1];
	return found && /^[0-9][0-9A-Za-z.-]{0,40}$/.test(found) ? found : null;
}

export type MacCpu = "arm64" | "x64";

/** The one installer of a release before the split into two builds. */
export function universalDmgUrl(version: string) {
	return `${REPOSITORY}/releases/download/desktop-v${version}/ytimesy-${version}-mac-universal.dmg`;
}

/** The installer the feed's release has for this CPU, or null when it names none. */
export function macDmgFromFeed(feed: string, cpu: MacCpu): string | null {
	const version = feedVersion(feed);
	if (!version) return null;
	const named = new Set(
		[...feed.matchAll(/^\s*-?\s*url:\s*(\S+)\s*$/gm)].map((match) => match[1]),
	);
	const universal = universalDmgUrl(version);
	const own = universal.replace(/universal\.dmg$/, `${cpu}.dmg`);
	return [own, universal].find((url) => named.has(url)) ?? null;
}

const KEEP_MS = 5 * 60_000;
const RETRY_MS = 30_000;

/**
 * Answers the newest installer for a CPU: the feed's, kept five minutes; when
 * the feed cannot be read, the last one read, else `fallback`'s universal
 * installer (and it asks again soon).
 */
export function latestMacDmg(input: {
	readonly fetch: (url: string) => Promise<Response>;
	readonly now: () => number;
	/** A released version with a universal installer. */
	readonly fallback: string;
}) {
	let known: string | null = null;
	let askAgainAt = Number.NEGATIVE_INFINITY;
	return async function latest(cpu: MacCpu): Promise<string> {
		const now = input.now();
		if (now >= askAgainAt)
			try {
				const response = await input.fetch(DESKTOP_FEED_URL);
				const feed = response.ok ? await response.text() : "";
				if (!macDmgFromFeed(feed, "arm64"))
					throw new Error("no installer in the feed");
				known = feed;
				askAgainAt = now + KEEP_MS;
			} catch {
				askAgainAt = now + RETRY_MS;
			}
		return (
			(known && macDmgFromFeed(known, cpu)) ?? universalDmgUrl(input.fallback)
		);
	};
}
