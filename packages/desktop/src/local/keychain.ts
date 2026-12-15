/**
 * What the OS keychain really is, from what Electron's safeStorage reports.
 * No Electron here, so it is tested on every OS (keychain.test.ts).
 *
 * - "system": macOS Keychain, Windows DPAPI, or a Linux keyring (libsecret
 *   through GNOME Keyring or KeePassXC, KWallet). Real encryption at rest.
 * - "weak": Linux with no keyring, where Chromium falls back to "basic_text"
 *   (a fixed key built into the app): no better than plain text.
 * - "none": safeStorage is not available at all.
 */
export type KeychainKind = "system" | "weak" | "none";

export function keychainKind(input: {
	readonly platform: NodeJS.Platform;
	/** `safeStorage.isAsyncEncryptionAvailable()`. */
	readonly available: boolean;
	/** `safeStorage.getSelectedStorageBackend()` (Linux only; other systems say "not_used"). */
	readonly backend?: string;
	/**
	 * An unpackaged development run that asked for the mock keychain
	 * (dev-hooks.ts devMockKeychain; the journeys on a Linux runner with no
	 * keyring): a keyring-less Linux counts as system. Never in an installed build.
	 */
	readonly devMock?: boolean;
}): KeychainKind {
	if (!input.available) return "none";
	if (input.devMock) return "system";
	if (input.platform !== "linux") return "system";
	return input.backend === "basic_text" ||
		input.backend === "unknown" ||
		input.backend === undefined
		? "weak"
		: "system";
}

/** The refusal for a secret that must never sit under a fixed key. */
export const WEAK_KEYCHAIN_MESSAGE =
	"This computer has no keyring (GNOME Keyring or KWallet), so a secret cannot be protected here. Install and unlock one, then restart ytimesy.";
