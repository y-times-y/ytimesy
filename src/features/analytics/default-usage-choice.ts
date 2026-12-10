import type { ConsentTier } from "./consent-tier";
import type { ReplayBrowserBlock, ReplayChoice } from "./replay-choice";

/**
 * The desktop app shares usage and crash reports unless the person turns it
 * off (Settings > Privacy): no card, no question. Where the law asks first
 * (consent-tier.ts "analytics": the EU, EEA, UK, Switzerland, Turkey, South
 * Korea, Quebec) it stays off until they turn it on there. Any choice already
 * made, and a browser privacy signal, are left alone. The website keeps its
 * banner. Returns the choice to record, or null to leave things as they are.
 */
export function defaultUsageChoice(input: {
	readonly desktop: boolean;
	readonly regionTier: ConsentTier;
	readonly choice: ReplayChoice | null;
	readonly block: ReplayBrowserBlock | null;
}): ReplayChoice | null {
	if (!input.desktop || input.choice !== null || input.block !== null)
		return null;
	return input.regionTier === "analytics" ? null : "allowed";
}

/** What the desktop's Settings > Privacy switch says under its title. */
export function desktopUsageSettingMeta(regionTier: ConsentTier): string {
	return regionTier === "analytics"
		? "Off until you turn it on."
		: "On by default. You can turn it off any time.";
}
