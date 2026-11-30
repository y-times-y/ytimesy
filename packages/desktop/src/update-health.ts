/**
 * Whether this version of the app starts well, for the update rollback
 * (docs/desktop-release.md). Each start is counted, and a start that shows
 * its window and stays up a minute marks the version healthy. A version that
 * started three times without that (it crashed or hung at start, the way a
 * bad update does) is reported: the app checks its feed at once, which the
 * release owner points back at the last good version to roll everyone back,
 * and offers the person that version's installer meanwhile.
 *
 * Kept in update-health.json in the app's data folder: versions and counts.
 */
import fs from "node:fs";
import path from "node:path";

export const HEALTHY_AFTER_MS = 60_000;
export const FAILED_STARTS = 3;

export type UpdateHealth = {
	readonly version: string;
	/** Starts of this version that have not become healthy yet. */
	readonly starts: number;
	readonly healthy: boolean;
	/** The last version that started well (before this one, or this one). */
	readonly lastGood: string | null;
};

const FILE = "update-health.json";

function read(folder: string): UpdateHealth | null {
	try {
		const value = JSON.parse(
			fs.readFileSync(path.join(folder, FILE), "utf8"),
		) as UpdateHealth;
		return typeof value?.version === "string" &&
			typeof value.starts === "number"
			? value
			: null;
	} catch {
		return null;
	}
}

function write(folder: string, health: UpdateHealth) {
	try {
		fs.mkdirSync(folder, { recursive: true });
		fs.writeFileSync(path.join(folder, FILE), JSON.stringify(health));
	} catch {
		// Bookkeeping only: never stops the app.
	}
	return health;
}

/** Counts this start; a new version starts its count from one. */
export function recordStart(folder: string, version: string): UpdateHealth {
	const saved = read(folder);
	if (!saved || saved.version !== version)
		return write(folder, {
			version,
			starts: 1,
			healthy: false,
			lastGood: saved?.healthy ? saved.version : (saved?.lastGood ?? null),
		});
	return write(folder, {
		...saved,
		starts: saved.healthy ? 1 : saved.starts + 1,
	});
}

export function recordHealthy(folder: string, version: string) {
	return write(folder, {
		version,
		starts: 0,
		healthy: true,
		lastGood: version,
	});
}

/** The version to go back to when this one keeps failing to start; null otherwise. */
export function failingVersion(health: UpdateHealth) {
	return !health.healthy &&
		health.starts >= FAILED_STARTS &&
		health.lastGood &&
		health.lastGood !== health.version
		? { failing: health.version, lastGood: health.lastGood }
		: null;
}

/** Where a person downloads a version's installers by hand. */
export function releasePage(version: string) {
	return `https://github.com/y-times-y/ytimesy/releases/tag/desktop-v${version}`;
}
