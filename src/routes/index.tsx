import { createFileRoute, redirect } from "@tanstack/react-router";
import {
	lazy,
	type ReactNode,
	Suspense,
	use,
	useEffect,
	useState,
} from "react";
import setiFont from "../assets/fonts/seti.woff?url";
import { asWorkspacePage, type WorkspacePage } from "../domain/chat-address";
import { installedAddress, isInstallReturn } from "../domain/github-install";
import { WORKSPACE_PANES_END } from "../features/app/first-paint";
import {
	DesktopWelcome,
	loadSignInScreen,
} from "../features/auth/desktop-welcome";
import { IdentityGateCore } from "../features/auth/identity-gate-core";
import {
	SITE_JSON_LD,
	SITE_ORIGIN,
	SITE_PREVIEW_META,
	SITE_TITLE,
} from "../features/blog/posts";
import { landingHeadLinks } from "../features/landing/landing-first-paint";
import { FrontPage, loadFrontPage } from "../features/landing/load-front-page";
import { useFirstAnswerSeen } from "../features/onboarding/first-answer";
import { useSetupOpen } from "../features/onboarding/setup-open";
import {
	getWorkspaceBootstrap,
	type OpenChatView,
	type StreamedChatView,
} from "../features/sessions/codex-session.fn";
import { TrainingConsentPrompt } from "../features/workspace/training-consent-prompt";
import { WorkspaceHome } from "../features/workspace/workspace-home";

/**
 * A chat link: `/?chat=<id>`, or `/?project=<id>&chat=<id>` (GitHub wake-ups);
 * `/?page=issues` (shown as `/issues`) opens a full page of the sidebar.
 */
type ChatLink = { chat?: string; project?: string; page?: WorkspacePage };

export const Route = createFileRoute("/")({
	// Other parameters (addProject, mcpSignIn, ...) stay as they are.
	validateSearch: (search: Record<string, unknown>): ChatLink =>
		({
			...search,
			chat: typeof search.chat === "string" ? search.chat : undefined,
			project: typeof search.project === "string" ? search.project : undefined,
			page: asWorkspacePage(search.page) ?? undefined,
		}) as ChatLink,
	// GitHub's app settings may send an installation to the site's own address:
	// that is a person on their way back to the app, not a visitor.
	beforeLoad: ({ location }) => {
		const query = new URLSearchParams(location.searchStr);
		if (isInstallReturn(query))
			throw redirect({ href: installedAddress(query) });
	},
	// The page reads its data once. The app rewrites the address bar itself
	// (a handled link, a sign-in return), and the router takes each rewrite
	// as a navigation: reloading then would remount the page with another
	// chat open. A chat link is therefore not a loader dependency either.
	shouldReload: false,
	loader: async ({ location }) => {
		const link = location.search as ChatLink;
		const bootstrap = await getWorkspaceBootstrap({
			data: { chatId: link.chat, projectId: link.project },
		});
		// Signed out, the desktop shows the sign-in card and the web its front
		// page: that code is in hand before the page renders (and before React
		// hydrates it).
		if (!bootstrap.signedIn)
			await (bootstrap.desktop ? loadSignInScreen() : loadFrontPage());
		// Navigating here in the browser: the page shows with its chat open,
		// not first without it. Only the server's page streams it in.
		if (
			typeof window !== "undefined" &&
			bootstrap.openChatView instanceof Promise
		)
			return { ...bootstrap, openChatView: await bootstrap.openChatView };
		return bootstrap;
	},
	// The signed-in page's first paint waits until the chat and the right
	// panel are both parsed (WORKSPACE_PANES_END): a half-parsed page would
	// paint the chat full width, its transcript at the top, then move both.
	// Browsers without render-blocking expect links ignore it.
	head: ({ loaderData }) => ({
		// Search results show the landing page's own title; the signed-in
		// app keeps the short tab title.
		meta:
			loaderData?.signedIn || loaderData?.desktop
				? SITE_PREVIEW_META
				: [{ title: SITE_TITLE }, ...SITE_PREVIEW_META],
		links: loaderData?.signedIn
			? [
					{
						rel: "expect",
						href: `#${WORKSPACE_PANES_END}`,
						blocking: "render",
					},
					// The file-type icons' font (a file, not inlined in the stylesheet:
					// it was 40 KB of every first load's render-blocking CSS) loads
					// beside the stylesheet, as the Inter font does.
					{
						rel: "preload",
						href: setiFont,
						as: "font",
						type: "font/woff",
						crossOrigin: "anonymous",
					},
				]
			: [
					{ rel: "canonical", href: `${SITE_ORIGIN}/` },
					// The front page's first paint waits until its top is parsed:
					// a half-parsed preview would paint, then move.
					...landingHeadLinks({
						signedIn: false,
						desktop: Boolean(loaderData?.desktop),
					}),
				],
		scripts: loaderData?.signedIn
			? []
			: [{ type: "application/ld+json", children: SITE_JSON_LD }],
	}),
	component: HomePage,
});

function HomePage() {
	const {
		session,
		signedIn,
		desktop,
		userId,
		projects,
		chats,
		projectChats,
		openChatView,
		openChatId,
		account,
		renderedAtMs,
		userHub,
		inspector,
		savedPullRequests,
		savedDefaultBranches,
		savedPins,
	} = Route.useLoaderData();
	const { page } = Route.useSearch();
	const home = (openChat?: OpenChatView) => (
		<WorkspaceHome
			initialPage={page}
			initialSession={session}
			initialProjects={projects}
			initialChats={chats}
			initialProjectChats={projectChats}
			initialChatView={openChat}
			account={account}
			userId={userId}
			renderedAtMs={renderedAtMs}
			userHub={userHub}
			savedInspector={inspector}
			savedPullRequests={savedPullRequests}
			savedDefaultBranches={savedDefaultBranches}
			savedPins={savedPins}
		/>
	);
	// A new account opens the workspace straight away. GitHub, a model and the
	// privacy choice are asked for where they are needed: the composer's project
	// picker, a send that has no model, and the privacy card below.
	return (
		<IdentityGateCore
			initialSignedIn={signedIn}
			signedOut={desktop ? <DesktopWelcome /> : <FrontPage />}
		>
			{/* Accounts that never set training consent see its card once. */}
			<TrainingPromptAfterSetup />
			<StarPromptAfterHydration />
			{openChatView instanceof Promise ? (
				// A slow read of the chat: the page streams with the chat open
				// but its transcript still empty (title, composer, sidebar in
				// place), and the transcript fills in when the read lands.
				<Suspense
					fallback={home(
						openChatId
							? {
									...session,
									agentSessionId: openChatId,
									// The composer's branch shows before the transcript lands.
									selectedBranch:
										chats?.chats?.find((chat) => chat.id === openChatId)
											?.selectedBranch ?? null,
								}
							: undefined,
					)}
				>
					<WithOpenChat view={openChatView}>{home}</WithOpenChat>
				</Suspense>
			) : (
				home(openChatView)
			)}
		</IdentityGateCore>
	);
}

function WithOpenChat({
	view,
	children,
}: {
	view: StreamedChatView;
	children: (openChat?: OpenChatView) => ReactNode;
}) {
	return children(use(view));
}

const StarPrompt = lazy(() => import("../features/workspace/star-prompt"));

/** The "Star on GitHub" card is client-only: nothing of it is in the server HTML. */
function StarPromptAfterHydration() {
	const [hydrated, setHydrated] = useState(false);
	useEffect(() => setHydrated(true), []);
	if (!hydrated) return null;
	return (
		<Suspense fallback={null}>
			<StarPrompt />
		</Suspense>
	);
}

/** The privacy card waits until an agent has done something for the person, and nothing else is being asked. */
function TrainingPromptAfterSetup() {
	const setupOpen = useSetupOpen();
	return <TrainingConsentPrompt hold={!useFirstAnswerSeen() || setupOpen} />;
}
