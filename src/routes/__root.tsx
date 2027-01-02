import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRootRoute, HeadContent, Scripts } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { DESKTOP_MARK_SCRIPT } from "#/domain/desktop-bridge";
import { DIAGNOSTIC_BOOT_SCRIPT } from "#/features/app/diagnostic-switches";
import { startLoopClock } from "#/features/app/loop-clock";
import { startRendererDiagnostics } from "#/features/app/renderer-diagnostics";
import {
	refetchOnFocusUnlessPushed,
	userHubStore,
} from "#/features/workspace/user-hub-store";
import interLatin from "../assets/fonts/inter-latin-wght-400-700.woff2?url";
import { Analytics } from "../features/analytics/analytics";
import { AppError, AppNotFound } from "../features/app/app-status";
import { FIRST_PAINT_SCRIPT } from "../features/app/first-paint";
import { LinkFailureToasts } from "../features/app/link-failure-toast";
import { NewVersionNotice } from "../features/app/new-version-notice";
import { PrivacyRegionProvider } from "../features/app/privacy-region";
import { readPrivacyRegionFn } from "../features/app/privacy-region.fn";
import { SPECULATION_RULES } from "../features/app/speculation-rules";
import { AuthProviders } from "../features/auth/auth-providers";
import { IDENTITY_OPTIONS_KEY } from "../features/auth/identity-options";
import { readIdentityOptionsFn } from "../features/auth/identity-options.fn";
import { LegalUpdateNotice } from "../features/auth/legal-acceptance-prompt";
import { VISITOR_BOOT_SCRIPT } from "../features/landing/visitor-system";
import { ThisComputerLoader } from "../features/local-devices/this-computer-loader";
import appTokensCss from "../features/mods/app-tokens.css?url";
import { CustomizationFlagProvider } from "../features/mods/customization-flag";
import { readCustomizationFlagFn } from "../features/mods/customizations.fn";
import { CustomizationsHost } from "../features/mods/customizations-host";
import { CustomizeReviewCard } from "../features/mods/customize-review";
import { ModHost } from "../features/mods/mod-host";
import { USER_STYLES_BOOT_SCRIPT } from "../features/mods/user-styles";
import { SUGGESTION_BOOT_SCRIPT } from "../features/sessions/next-suggestion-client";
import { ReconnectingNotice } from "../features/workspace/reconnecting-notice";
import { followOtherTabSaves } from "../lib/optimistic-mutation";
import appCss from "../styles.css?url";

export const Route = createRootRoute({
	notFoundComponent: AppNotFound,
	errorComponent: AppError,
	// The visitor's region, read once with the server's page: the EU/UK
	// defaults (no replay, training off) are right from the first paint.
	// The sign-in card's provider set comes with it, so /auth/sign-in does
	// not show "Loading sign-in options" and then swap to the form.
	// The customization flag too (domain/customization-flag.ts): off, the page
	// carries none of "make the app your own" from the first paint.
	loader: async () => {
		const [region, identity, customization] = await Promise.all([
			readPrivacyRegionFn(),
			readIdentityOptionsFn(),
			readCustomizationFlagFn(),
		]);
		return { ...region, identity, customization };
	},
	staleTime: Number.POSITIVE_INFINITY,
	shouldReload: false,
	head: ({ loaderData }) => ({
		meta: [
			{
				charSet: "utf-8",
			},
			{
				name: "viewport",
				content:
					"width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content",
			},
			{
				title: "ytimesy",
			},
		],
		links: [
			// For search engines, which read neither SVG media queries nor the
			// tab icons below: the opaque Y (brand/github-avatar.png), square,
			// a multiple of 48 px; /favicon.ico holds 16-48 px of the same.
			{
				rel: "icon",
				type: "image/png",
				sizes: "96x96",
				href: "/brand/favicon-96.png",
			},
			// The Y mark in the tab: dark artwork on light tab bars, light on dark.
			{
				rel: "icon",
				type: "image/svg+xml",
				href: "/brand/mark-dark.svg",
				media: "(prefers-color-scheme: light)",
			},
			{
				rel: "icon",
				type: "image/svg+xml",
				href: "/brand/mark-light.svg",
				media: "(prefers-color-scheme: dark)",
			},
			{ rel: "apple-touch-icon", href: "/brand/favicon-192.png" },
			// The text's font downloads with the stylesheet instead of after it.
			{
				rel: "preload",
				href: interLatin,
				as: "font",
				type: "font/woff2",
				crossOrigin: "anonymous",
			},
			{
				rel: "stylesheet",
				href: appCss,
			},
			// After the app's own sheet: the public theme tokens (ui-regions.ts) win over it.
			// Only with the customization flag; styles.css holds the same defaults.
			...(loaderData?.customization
				? [{ rel: "stylesheet", href: appTokensCss }]
				: []),
		],
	}),
	shellComponent: RootDocument,
});

function RootDocument({ children }: { children: React.ReactNode }) {
	const region = Route.useLoaderData();
	const identity = region?.identity ?? null;
	const [queryClient] = useState(() => {
		const client = new QueryClient({
			defaultOptions: {
				queries: {
					staleTime: 15000,
					retry: false,
					// While the user hub pushes changes, focus re-reads nothing.
					refetchOnWindowFocus: refetchOnFocusUnlessPushed,
				},
			},
		});
		// The sign-in card's providers come with the page, on the server and in
		// the first client render alike: nothing swaps in afterwards.
		if (identity) client.setQueryData(IDENTITY_OPTIONS_KEY, identity);
		return client;
	});
	useEffect(() => followOtherTabSaves(queryClient), [queryClient]);
	// The page's own errors go to the desktop app's diagnostics (nothing in a browser).
	useEffect(() => startRendererDiagnostics(), []);
	useEffect(() => startLoopClock(), []);
	// Any successful read shows the connection works (and is the moment to try
	// the live socket again): the "Reconnecting…" notice never outlives it.
	useEffect(
		() =>
			queryClient.getQueryCache().subscribe((event) => {
				if (event.type === "updated" && event.action.type === "success")
					userHubStore.noteHttpOk();
			}),
		[queryClient],
	);
	const strictRegion = region?.strict ?? false;
	const analyticsOptIn = region?.analyticsOptIn ?? strictRegion;
	const replayConsent = region?.replayConsent ?? false;
	const customization = region?.customization ?? false;
	return (
		<html
			lang="en"
			className="dark"
			// CSS that only customization needs keys on this (mods/controls.css).
			data-customization={customization ? "on" : undefined}
			suppressHydrationWarning
		>
			<head>
				{/* Server and client bundles minify the script differently; it ran once already. */}
				<script
					// biome-ignore lint/security/noDangerouslySetInnerHtml: our own constant script, no user input.
					dangerouslySetInnerHTML={{ __html: FIRST_PAINT_SCRIPT }}
					suppressHydrationWarning
				/>
				{/* In the desktop app, <html data-desktop> shows its controls from the first paint. */}
				<script
					// biome-ignore lint/security/noDangerouslySetInnerHtml: our own constant script, no user input.
					dangerouslySetInnerHTML={{ __html: DESKTOP_MARK_SCRIPT }}
				/>
				{/* The person's user styles from this browser's copy, before the first paint (no snap); only with the customization flag. */}
				{customization ? (
					<script
						// biome-ignore lint/security/noDangerouslySetInnerHtml: our own constant script, no user input.
						dangerouslySetInnerHTML={{ __html: USER_STYLES_BOOT_SCRIPT }}
						suppressHydrationWarning
					/>
				) : null}
				<script
					// biome-ignore lint/security/noDangerouslySetInnerHtml: our own constant script, no user input.
					dangerouslySetInnerHTML={{ __html: DIAGNOSTIC_BOOT_SCRIPT }}
					suppressHydrationWarning
				/>
				<script
					// biome-ignore lint/security/noDangerouslySetInnerHtml: our own constant script, no user input.
					dangerouslySetInnerHTML={{ __html: VISITOR_BOOT_SCRIPT }}
					suppressHydrationWarning
				/>
				{/* Suggestions turned off hide before the first paint; on, the server is told. */}
				<script
					// biome-ignore lint/security/noDangerouslySetInnerHtml: our own constant script, no user input.
					dangerouslySetInnerHTML={{ __html: SUGGESTION_BOOT_SCRIPT }}
					suppressHydrationWarning
				/>
				<HeadContent />
				<script
					type="speculationrules"
					// biome-ignore lint/security/noDangerouslySetInnerHtml: our own constant JSON, no user input.
					dangerouslySetInnerHTML={{ __html: SPECULATION_RULES }}
				/>
			</head>
			<body>
				<QueryClientProvider client={queryClient}>
					<PrivacyRegionProvider
						strict={strictRegion}
						analyticsOptIn={analyticsOptIn}
						replayConsent={replayConsent}
					>
						<CustomizationFlagProvider on={customization}>
							<AuthProviders>
								<Analytics country={region?.country ?? null} />
								<ThisComputerLoader />
								<LinkFailureToasts />
								{/* Off: no styles, no mods, no slots filled, no call to the desktop's mods service. */}
								{customization ? <CustomizationsHost /> : null}
								{customization ? <CustomizeReviewCard /> : null}
								{customization ? <ModHost /> : null}
								<LegalUpdateNotice />
								<NewVersionNotice />
								<ReconnectingNotice />
								{children}
							</AuthProviders>
						</CustomizationFlagProvider>
					</PrivacyRegionProvider>
				</QueryClientProvider>

				<Scripts />
			</body>
		</html>
	);
}
