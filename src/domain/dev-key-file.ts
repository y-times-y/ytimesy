import { join } from "node:path";

/**
 * Where the development runner (scripts/desktop-dev.ts) keeps the keys that
 * sign this computer's identity, so a paired computer stays paired between
 * runs. It lives in the person's home folder, not in the checkout: the
 * checkout's `.ytimesy` build folder is regenerated and was once replaced by a
 * git merge, which made new keys and left the paired computer's identity
 * unverifiable (the app then paired a second computer).
 */
export function devKeyFile(input: {
	readonly env: Readonly<Record<string, string | undefined>>;
	readonly home: string;
}) {
	const named = input.env.YTIMESY_DEV_KEY_FILE?.trim();
	return named || join(input.home, ".ytimesy-dev", "desktop-dev-keys.json");
}

/** The place earlier runs used (inside the checkout), read once to move the keys out. */
export function legacyDevKeyFile(root: string) {
	return join(root, ".ytimesy", "desktop-dev-keys.json");
}
