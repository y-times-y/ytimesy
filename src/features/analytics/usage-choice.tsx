import "./usage-choice.css";
import { useEffect, useState } from "react";
import { Switch } from "#/components/ui/switch";
import { desktopBridge } from "#/domain/desktop-bridge";
import { useConsentTier } from "../app/privacy-region";
import { setReplayChoice } from "./client";
import type { ConsentTier } from "./consent-tier";
import { replaySettingCopy } from "./replay-choice-setting";
import { useReplayChoice } from "./use-replay-choice";

/**
 * The desktop app asks every privacy question in one place: the "Your
 * privacy choice" step (first run, or the card for an account that never
 * chose) carries this switch beside "Help improve ytimesy", and the cookie
 * banner never shows there. The web keeps its banner.
 */

/** Where the region lets it start on: only where analytics is a notice. */
export function usageChoiceDefault(tier: ConsentTier) {
	return tier === "notice";
}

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

/** The switch's starting position and what Continue records. */
export function useUsageChoice() {
	const tier = useConsentTier();
	const [enabled, setEnabled] = useState(usageChoiceDefault(tier));
	return {
		tier,
		enabled,
		setEnabled,
		save: (value = enabled) => setReplayChoice(value ? "allowed" : "declined"),
		/** Closing the step keeps the region's default and stops asking. */
		keepDefault: () =>
			setReplayChoice(usageChoiceDefault(tier) ? "allowed" : "declined"),
	};
}

/**
 * Analytics and masked session replay, on or off for this app. Rendered on
 * the server too and shown only under <html data-desktop> (set before the
 * first paint), so the step never jumps.
 */
export function UsageChoice(props: {
	readonly tier: ConsentTier;
	readonly enabled: boolean;
	readonly onChange: (enabled: boolean) => void;
	readonly disabled?: boolean;
}) {
	const copy = replaySettingCopy(props.tier);
	return (
		<div className="usage-choice items-start gap-4 rounded-lg border bg-background/40 p-4 text-sm">
			<div className="flex flex-1 flex-col gap-1">
				<label htmlFor="usage-choice" className="font-medium text-foreground">
					{copy.title}
				</label>
				<span className="text-muted-foreground">
					Masked recordings and usage counts help us fix problems. Text, inputs
					and code are never recorded.{" "}
					<a
						href="/privacy#choices"
						className="underline underline-offset-4 hover:text-foreground"
					>
						Cookie settings
					</a>
				</span>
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
