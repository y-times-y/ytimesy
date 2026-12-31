/**
 * Versions of the desktop app (docs/desktop-versioning.md): `x.y.z` with an
 * optional pre-release (`0.2.0-beta.1`). The server names the oldest app it
 * still supports; an app below it must update (the app shows "Update
 * required"). Both the app and the server read this one file.
 */

const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

export function isDesktopVersion(value: string): boolean {
	return VERSION.test(value);
}

/** Numeric compare of x.y.z (a pre-release counts as its x.y.z). */
export function atLeast(version: string, minimum: string) {
	const parts = (value: string) =>
		value
			.split("-")[0]
			?.split(".")
			.map((part) => Number(part) || 0) ?? [];
	const a = parts(version);
	const b = parts(minimum);
	for (let i = 0; i < 3; i++) {
		if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
	}
	return true;
}

/** What the server says about desktop versions; every field is optional on the wire. */
export type DesktopVersionPolicy = {
	/** The oldest app version still supported; null: no minimum. */
	readonly minDesktopVersion: string | null;
	readonly latestStable: string | null;
	readonly latestBeta: string | null;
};

const NO_POLICY: DesktopVersionPolicy = {
	minDesktopVersion: null,
	latestStable: null,
	latestBeta: null,
};

const named = (value: string | undefined) => {
	const text = (value ?? "").trim();
	return isDesktopVersion(text) ? text : null;
};

/** The policy from settings (YTIMESY_DESKTOP_MIN_VERSION, _LATEST_STABLE, _LATEST_BETA); a value that is not a version counts as unset. */
export function desktopVersionPolicy(
	env: Readonly<Record<string, string | undefined>>,
): DesktopVersionPolicy {
	return {
		minDesktopVersion: named(env.YTIMESY_DESKTOP_MIN_VERSION),
		latestStable: named(env.YTIMESY_DESKTOP_LATEST_STABLE),
		latestBeta: named(env.YTIMESY_DESKTOP_LATEST_BETA),
	};
}

/** A policy read from the wire: anything unreadable is no policy (fail open). */
export function parseDesktopVersionPolicy(
	value: unknown,
): DesktopVersionPolicy {
	if (!value || typeof value !== "object") return NO_POLICY;
	const row = value as Record<string, unknown>;
	const pick = (key: string) =>
		typeof row[key] === "string" ? named(row[key] as string) : null;
	return {
		minDesktopVersion: pick("minDesktopVersion"),
		latestStable: pick("latestStable"),
		latestBeta: pick("latestBeta"),
	};
}

/**
 * Whether this app must update: only when the server names a minimum and the
 * app is below it. `latest` is what to install (the channel's latest, else
 * the minimum itself).
 */
export function requiredDesktopUpdate(
	current: string,
	policy: DesktopVersionPolicy,
	channel: "stable" | "beta",
): { readonly minimum: string; readonly latest: string } | null {
	const minimum = policy.minDesktopVersion;
	if (!minimum || atLeast(current, minimum)) return null;
	const latest = channel === "beta" ? policy.latestBeta : policy.latestStable;
	return { minimum, latest: latest ?? minimum };
}

/** A channel as people read it. Its key stays "beta" in feeds, settings and version numbers. */
export const desktopChannelName = (channel: "stable" | "beta") =>
	channel === "stable" ? "stable" : "early access";

/**
 * A version as a person reads it. Only someone on early access sees the
 * pre-release part; for everyone else 0.2.0-beta.15 is "0.2.0".
 */
export function shownDesktopVersion(
	version: string,
	channel: "stable" | "beta" | null,
): string {
	return channel === "beta" ? version : (version.split("-")[0] ?? version);
}

/** The copyable line: `0.2.0-beta.1 (early access, a1b2c3d)` or `0.2.0 (a1b2c3d)`; the commit says which build it is. */
export function desktopVersionLine(info: {
	readonly version: string;
	readonly channel: "stable" | "beta";
	readonly commit: string;
}): string {
	return info.channel === "beta"
		? `${info.version} (${desktopChannelName("beta")}, ${info.commit})`
		: `${shownDesktopVersion(info.version, "stable")} (${info.commit})`;
}
