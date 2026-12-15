/**
 * Which journeys a run includes, by the tag in the journey's name.
 *
 * A journey that needs a real macOS (Keychain, Dock, native menus, signing,
 * launchd) has `@mac` in its title. E2E_SET picks the group:
 *   all (default)  every journey: the release-time run
 *   linux          every journey without @mac: what the Linux runners run
 *   mac            only the @mac journeys: what the macOS runner runs on a pull request
 */
export const MAC_TAG = "@mac";

export function journeySetPattern(set: string | undefined): string | undefined {
	switch (set ?? "all") {
		case "all":
			return undefined;
		case "linux":
			return `^(?!.*${MAC_TAG}).*$`;
		case "mac":
			return MAC_TAG;
		default:
			throw new Error(`E2E_SET must be all, linux or mac, not "${set}".`);
	}
}
