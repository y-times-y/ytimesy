import "./usage-choice.css";
import { useEffect, useState } from "react";
import { DetailsTip } from "#/components/details-tip";
import { Switch } from "#/components/ui/switch";
import { desktopBridge } from "#/domain/desktop-bridge";
import { useConsentTier } from "../app/privacy-region";
import { setReplayChoice } from "./client";
import type { ConsentTier } from "./consent-tier";
import { useReplayChoice } from "./use-replay-choice";

/**
 * The desktop app's privacy card carries this switch ("Share usage and crash
 * reports") in its local section. The app is opt-in everywhere: it starts off
 * and nothing is collected until the person turns it on there or in Settings
 * > Privacy. The web keeps its banner.
 */

/** The details shown as the switch's tooltip (docs/diagnostics.md). */
export const USAGE_CHOICE_DETAILS =
	"Event names and counts, and error reports without messages or paths. A crash report can include a memory snapshot of the app, which may contain chat text. Crash reports are kept 30 days. Nothing is collected or sent while this is off.";

/** What the switch covers where the user is (consent-tier.ts). */
export function usageChoiceText(tier: ConsentTier) {
	return tier === "analytics"
		? "Usage counts and masked recordings help us fix problems. Text, inputs and code are never recorded."
		: "Masked recordings of how the app is used help us fix problems. Text, inputs and code are never recorded.";
}

/** Whether this page runs in the desktop app; false until after hydration. */
export function useInDesktopApp() {
	const [desktop, setDesktop] = useState(false);
	useEffect(() => setDesktop(desktopBridge() !== null), []);
	return desktop;
}

/**
 * Whether the desktop's privacy step still has to ask about analytics: this
 * device has no choice yet and no browser signal decides it.
 */
export function useUsageChoicePending() {
	const desktop = useInDesktopApp();
	const saved = useReplayChoice();
	return Boolean(desktop && saved && saved.choice === null && !saved.block);
}

/** The switch's position (off until the person turns it on) and what Continue records. */
export function useUsageChoice() {
	const tier = useConsentTier();
	const [enabled, setEnabled] = useState(false);
	return {
		tier,
		enabled,
		setEnabled,
		save: (value = enabled) => setReplayChoice(value ? "allowed" : "declined"),
	};
}

/**
 * Analytics and masked session replay, on or off for this app. Rendered on
 * the server too and shown only under <html data-desktop> (set before the
 * first paint), so the step never jumps.
 */
export function UsageChoice(props: {
	readonly enabled: boolean;
	readonly onChange: (enabled: boolean) => void;
	readonly disabled?: boolean;
}) {
	return (
		<div className="usage-choice items-start gap-4 rounded-lg border bg-background/40 p-3 text-sm">
			<div className="flex flex-1 flex-col gap-1">
				<label htmlFor="usage-choice" className="font-medium text-foreground">
					Share usage and crash reports
				</label>
				<DetailsTip>{USAGE_CHOICE_DETAILS}</DetailsTip>
			</div>
			<Switch
				id="usage-choice"
				checked={props.enabled}
				disabled={props.disabled}
				onCheckedChange={props.onChange}
				className="mt-0.5"
			/>
		</div>
	);
}
