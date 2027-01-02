import { useRouterState } from "@tanstack/react-router";
import { useEffect } from "react";
import { analyticsSurface } from "#/domain/analytics";
import { desktopBridge } from "#/domain/desktop-bridge";
import { authClient } from "#/features/auth/client";
import { useLegalAcceptedForReplay } from "#/features/auth/legal-acceptance-prompt";
import { useConsentTier } from "../app/privacy-region";
import {
	captureAnalytics,
	setAnalyticsUser,
	setConsentTier,
	setReplayChoice,
	setVisitorCountry,
} from "./client";
import { ConsentBanner, consentBannerVisible } from "./consent-banner";
import { defaultUsageChoice } from "./default-usage-choice";
import {
	captureFirstTouch,
	captureReferralCode,
	firstTouchEventProperties,
} from "./first-touch";
import { openedFromPhoneApp } from "./phone-app-page";
import { useInDesktopApp } from "./usage-choice";
import { useReplayChoice } from "./use-replay-choice";
import { startWebVitals } from "./web-vitals";

export function Analytics(props: { readonly country: string | null }) {
	const { data, isPending } = authClient.useSession();
	const userId = data?.user.id ?? null;
	// What waits for the visitor's Accept depends on where they are
	// (consent-tier.ts). A signed-in user also needs the current Privacy Policy.
	const regionTier = useConsentTier();
	const legalAccepted = useLegalAcceptedForReplay();
	const replay = userId === null || legalAccepted;
	const saved = useReplayChoice();
	const choice = saved?.choice ?? null;
	// The desktop app has no banner or card for this: it is on by default.
	const desktop = useInDesktopApp();
	// The app counts as an opt-in place (client.ts currentTier) until the choice
	// is recorded: on by default outside the regions that ask first.
	const inApp = typeof window !== "undefined" && desktopBridge() !== null;
	const tier = inApp ? "analytics" : regionTier;
	// The app shares usage and crash reports unless turned off in Settings:
	// recorded here at the first run, with no card (default-usage-choice.ts).
	const automaticChoice = saved
		? defaultUsageChoice({
				desktop: inApp,
				regionTier,
				choice: saved.choice,
				block: saved.block,
			})
		: null;
	useEffect(() => {
		if (automaticChoice) setReplayChoice(automaticChoice);
	}, [automaticChoice]);
	// Before any effect below can start the client.
	setConsentTier(tier);
	setVisitorCountry(props.country);
	// The first-touch cookie is non-essential: not before an Accept in the
	// opt-in regions.
	const strictRegion = tier === "analytics" && choice !== "allowed";
	// Pageviews start counting once analytics may run, not on every choice.
	const analyticsOn = tier !== "analytics" || choice === "allowed";
	const pathname = useRouterState({
		select: (state) => state.location.pathname,
	});
	// After hydration, so the first paint is untouched: where this visitor
	// first came from, then ref/utm_* removed from the address bar.
	useEffect(() => {
		captureReferralCode();
		if (openedFromPhoneApp()) return;
		captureFirstTouch({ strictRegion });
	}, [strictRegion]);
	useEffect(() => {
		startWebVitals();
	}, []);
	// biome-ignore lint/correctness/useExhaustiveDependencies: an Accept or a withdrawal (choice) must re-run this: the client starts, or replay starts or stops, only once it sees it.
	useEffect(() => {
		if (!isPending) setAnalyticsUser(userId, { replay });
	}, [isPending, userId, replay, choice]);
	// In the desktop app: that it opened, and what the app itself reports
	// (relayed here so the same consent applies; the app sends nothing).
	useEffect(() => {
		const desktop = desktopBridge();
		if (!desktop || !analyticsOn) return;
		captureAnalytics("desktop_opened", {});
		return desktop.onAppEvent?.((name, errorClass) =>
			captureAnalytics("desktop_event", {
				name,
				...(errorClass ? { error_class: errorClass } : {}),
			}),
		);
	}, [analyticsOn]);
	useEffect(() => {
		if (!isPending && analyticsOn)
			captureAnalytics("app_viewed", {
				surface: analyticsSurface(pathname),
				...firstTouchEventProperties(),
			});
	}, [isPending, pathname, analyticsOn]);
	if (
		!saved ||
		desktop ||
		openedFromPhoneApp() ||
		!consentBannerVisible({
			tier,
			choice: saved.choice,
			block: saved.block,
			signedIn: userId !== null,
		})
	)
		return null;
	return <ConsentBanner tier={tier} onChoose={setReplayChoice} />;
}
