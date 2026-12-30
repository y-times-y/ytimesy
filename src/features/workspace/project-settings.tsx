import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
	Archive,
	Blocks,
	BookMarked,
	Bot,
	Folder,
	Gauge,
	Import,
	Laptop,
	LifeBuoy,
	Mail,
	MessageSquare,
	Palette,
	Plug,
	Shield,
	User,
	UserPlus,
	X,
} from "lucide-react";
import { ScrollArea } from "radix-ui";
import {
	type FormEvent,
	type ReactNode,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { MenuSelect } from "#/components/ui/menu-select";
import {
	accountDeletionConfirmed,
	accountDeletionPhrase,
} from "#/domain/account-deletion";
import type { OpenedSessionView } from "#/domain/agent-sessions-view";
import type { CodexUsage } from "#/domain/codex-usage";
import { desktopBridge } from "#/domain/desktop-bridge";
import { isLocalProjectId } from "#/domain/local-chat-reads";
import { useLocalOnlyActive } from "#/domain/local-first-active";
import type {
	ProjectSecretKind,
	PublicProjectSecret,
} from "#/domain/project-secret";
import { type Project, projectDisplayName } from "#/domain/projects";
import {
	memberSince,
	SIGN_IN_METHOD_LABELS,
	type SignInMethod,
} from "#/domain/sign-in-methods";
import type { UserAgentAccount } from "#/domain/user-agent-account";
import {
	accountDisplayName,
	accountInitials,
	accountUsesCloud,
	type SettingsSection,
	settingsNavItems,
} from "#/domain/workspace-settings";
import {
	type XaiSubscriptionView,
	xaiSubscriptionMessage,
	xaiSubscriptionNeedsSignIn,
} from "#/domain/xai-subscription";
import { ReplayChoiceSection } from "#/features/analytics/replay-choice-setting";
import { useInDesktopApp } from "#/features/analytics/usage-choice";
import { DISCORD_URL, GITHUB_URL } from "#/features/landing/community-links";
import { DiscordMark } from "#/features/landing/discord-mark";
import { LocalDevicesSettings } from "#/features/local-devices/local-devices-settings";
import { useLocalProjects } from "#/features/local-devices/use-local-projects";
import { shownError } from "#/lib/shown-error";
import { authClient } from "../auth/client";
import { CodingSessionsSettings } from "../local-import/coding-sessions-settings";
import { ContinueSessionCard } from "../local-import/continue-session-card";
import { PastImports } from "../local-import/past-imports";
import { useCustomizationOn } from "../mods/customization-flag";
import { ModsSettings } from "../mods/mods-settings";
import { AddProjectForm } from "../projects/add-project-form";
import { requestJson } from "../projects/api";
import { clearChatCache } from "../sessions/chat-cache";
import { ChatgptSignIn, DeviceCodeHint } from "../sessions/chatgpt-sign-in";
import { getClaudeSubscription } from "../sessions/claude-subscription.fn";
import {
	ClaudeSubscriptionRow,
	useClaudeSubscriptionShown,
} from "../sessions/claude-subscription-row";
import {
	ClaudeSubscriptionUsage,
	CodexSubscriptionUsage,
	GrokSubscriptionUsage,
} from "../sessions/codex-usage";
import { McpServers } from "../sessions/mcp-servers";
import { ModelConnections } from "../sessions/model-connections";
import { ModelFailoverSettings } from "../sessions/model-failover-settings";
import { NextSuggestionSettings } from "../sessions/next-suggestion-settings";
import { Plugins } from "../sessions/plugins";
import { SubscriptionAccountsSection } from "../sessions/subscription-accounts";
import { SubscriptionConnectionRow } from "../sessions/subscription-connection-row";
import { disconnectXaiSubscriptionFn } from "../sessions/xai-subscription.fn";
import { XaiSubscriptionSignIn } from "../sessions/xai-subscription-sign-in";
import { ArchivedSettings } from "./archived-settings";
import { DefaultBranchPushSettings } from "./default-branch-push-settings";
import { EnvironmentSettings } from "./environment-settings";
import { GithubMark } from "./github-mark";
import { InfrastructureUsage } from "./infrastructure-usage";
import { infrastructureUsageFn } from "./infrastructure-usage.fn";
import { MachineSizeSettings } from "./machine-size-settings";
import { MemorySettings } from "./memory-settings";
import { NetworkAccessSettings } from "./network-access-settings";
import { NoticeSettingsSection } from "./notice-settings";
import {
	deleteAccountSecretFn,
	deleteProjectSecretFn,
	listAccountSecretsFn,
	listProjectSecretsFn,
	saveProjectSecretFn,
} from "./project-secrets.fn";
import { ReferralSection } from "./referral-invite";
import { prefetchSettings } from "./settings-prefetch";
import { ProblemLine } from "./settings-problem";
import { codexSubscriptionUsageFn } from "./subscription-usage.fn";
import {
	ProjectTrainingSettings,
	TrainingConsentSettings,
} from "./training-consent-settings";
import { UsageReport } from "./usage-report";
import {
	anyChatTurn,
	pollUnlessPushed,
	useHubDelivery,
	useHubRead,
} from "./user-hub-store";
import { YModeSettings } from "./y-mode-settings";

type AccountView = {
	readonly user: {
		readonly name?: string | null;
		readonly email?: string | null;
		readonly image?: string | null;
		readonly createdAt?: string | null;
	};
	/** How this account signs in (absent from an older server). */
	readonly signInMethods?: readonly SignInMethod[];
	readonly githubConnected: boolean;
	readonly agentAccount: UserAgentAccount;
	/** Absent while the SuperGrok feature switch is off. */
	readonly xaiSubscription?: XaiSubscriptionView;
};

const sectionIcon = {
	account: User,
	chat: MessageSquare,
	privacy: Shield,
	memory: BookMarked,
	github: GithubMark,
	import: Import,
	computer: Laptop,
	project: Folder,
	agents: Bot,
	plugins: Blocks,
	mods: Palette,
	mcp: Plug,
	usage: Gauge,
	referral: UserPlus,
	archived: Archive,
	support: LifeBuoy,
} as const;

export function ProjectSettings({
	open,
	projectId,
	projects,
	selectedProject,
	onProjectAdded,
	onSignOut,
	onSetUpEnvironment,
	onSessionReady,
	onClose,
	initialSection,
	replaceKeyId,
}: {
	open: boolean;
	/** The section to show when the panel opens, e.g. after an OAuth round trip. */
	initialSection?: SettingsSection;
	/** Settings > Agents opens on this API key's Replace form. */
	replaceKeyId?: string;
	codexUsage?: CodexUsage;
	projectId?: string;
	projects: readonly Project[];
	selectedProject?: Project;
	onProjectAdded: (project: Project) => void;
	onSignOut: () => void;
	/** Starts a new chat in that project with the environment setup request. */
	onSetUpEnvironment?: (projectId: string) => void;
	/** The desktop app: a coding session chosen in Settings > Import goes to a new chat. */
	onSessionReady?: (opened: OpenedSessionView) => void;
	onClose: () => void;
}) {
	const [pickedSection, setSection] = useState<SettingsSection>("account");
	useEffect(() => {
		if (open && initialSection) setSection(initialSection);
	}, [open, initialSection]);
	// Referral and the cloud usage windows are for the cloud: a local-only
	// account with no cloud project sees neither.
	const localOnly = useLocalOnlyActive();
	const usesCloud = accountUsesCloud({ localOnly, projects });
	const inDesktop = useInDesktopApp();
	// Mods only with the customization flag (domain/customization-flag.ts).
	const customization = useCustomizationOn();
	const navItems = settingsNavItems({
		usesCloud,
		desktop: inDesktop,
		customization,
	});
	const section = navItems.some((item) => item.id === pickedSection)
		? pickedSection
		: "account";
	// On a phone the sections are one scrolling row: the open one is in view.
	const sectionsNav = useRef<HTMLElement>(null);
	useEffect(() => {
		const nav = sectionsNav.current;
		const current = nav?.querySelector<HTMLElement>(
			`[data-section="${section}"]`,
		);
		if (!open || !nav || !current) return;
		const row = nav.getBoundingClientRect();
		const tab = current.getBoundingClientRect();
		if (tab.left < row.left || tab.right > row.right)
			nav.scrollLeft += tab.left - row.left - (row.width - tab.width) / 2;
	}, [open, section]);
	const [settingsProjectId, setSettingsProjectId] = useState<string>();
	// Each opening starts on the project in view; a project picked in an
	// earlier opening does not stick.
	useEffect(() => {
		if (open) setSettingsProjectId(undefined);
	}, [open]);
	const readSubscriptionUsage = useServerFn(codexSubscriptionUsageFn);
	// Shared with the model picker's plan line (plan-usage.tsx).
	const hubDelivery = useHubDelivery();
	const subscriptionUsage = useQuery({
		queryKey: ["codex-subscription-usage"],
		queryFn: () => readSubscriptionUsage(),
		// Read with the panel, so Agents shows at its full height when picked.
		enabled: open,
		staleTime: 30_000,
		// A plan's use moves with turns: while the user's hub pushes, read
		// when a turn starts or ends instead of every minute.
		refetchInterval:
			open && section === "agents"
				? pollUnlessPushed(hubDelivery, 60_000)
				: false,
		retry: false,
	});
	useHubRead(
		anyChatTurn,
		() => void subscriptionUsage.refetch({ cancelRefetch: false }),
		{ enabled: open && section === "agents", minIntervalMs: 60_000 },
	);
	const readUsage = useServerFn(infrastructureUsageFn);
	// Shared with the usage banner's cache; only the operator's flag is read here.
	const admin = useQuery({
		queryKey: ["infrastructure-usage"],
		queryFn: () => readUsage(),
		enabled: open && section === "referral",
		staleTime: 60_000,
		retry: false,
	});
	const account = useQuery({
		queryKey: ["account"],
		queryFn: () => requestJson<AccountView>("/api/account"),
		enabled: open,
		staleTime: 60_000,
	});
	// The sections' saved values are read ahead: once while the app is idle
	// and again when the panel opens (or another project is picked), so a
	// section shows its switches as saved the moment it is picked.
	const queryClient = useQueryClient();
	const prefetchProjectId =
		settingsProjectId ?? selectedProject?.id ?? projectId;
	useEffect(() => {
		if (open) prefetchSettings(queryClient, prefetchProjectId);
	}, [open, prefetchProjectId, queryClient]);
	const idleProjectId = selectedProject?.id ?? projectId;
	useEffect(() => {
		const read = () => prefetchSettings(queryClient, idleProjectId);
		if (typeof window.requestIdleCallback === "function") {
			const handle = window.requestIdleCallback(read, { timeout: 4000 });
			return () => window.cancelIdleCallback(handle);
		}
		const timer = setTimeout(read, 1500);
		return () => clearTimeout(timer);
	}, [idleProjectId, queryClient]);

	useEffect(() => {
		if (!open) return;
		function onKey(event: KeyboardEvent) {
			if (event.key === "Escape") onClose();
		}
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [open, onClose]);

	if (!open) return null;

	// The desktop app reads sessions itself; a browser keeps the copy-prompt card.
	const desktopSessions = Boolean(desktopBridge()?.local?.agentSessions);
	const user = account.data?.user;
	const githubConnected = account.data?.githubConnected ?? false;
	const currentProject =
		selectedProject ?? projects.find((row) => row.id === projectId);
	const settingsProject =
		projects.find((row) => row.id === settingsProjectId) ?? currentProject;

	return createPortal(
		<div className="settings-overlay">
			<button
				type="button"
				className="settings-backdrop"
				aria-label="Close settings"
				onClick={onClose}
			/>
			<section
				className="settings-panel"
				data-slot="settings"
				aria-label="Settings"
			>
				<header className="settings-panel-head">
					<h2>Settings</h2>
					<button
						type="button"
						className="settings-close"
						aria-label="Close settings"
						onClick={onClose}
					>
						<X size={16} />
					</button>
				</header>
				<div className="settings-shell">
					<nav
						ref={sectionsNav}
						className="settings-nav"
						aria-label="Settings sections"
					>
						{navItems.map((item) => {
							const Icon = sectionIcon[item.id];
							return (
								<button
									key={item.id}
									type="button"
									data-section={item.id}
									aria-current={section === item.id ? "page" : undefined}
									onClick={() => setSection(item.id)}
								>
									<Icon size={16} strokeWidth={1.5} />
									{item.label}
								</button>
							);
						})}
					</nav>
					<ScrollArea.Root className="settings-scroll-root">
						<ScrollArea.Viewport className="settings-scroll-viewport">
							<div className="settings-body">
								{section === "account" ? (
									<AccountSection
										loading={account.isPending}
										error={shownError(account.error)}
										onRetry={() => void account.refetch()}
										user={user}
										signInMethods={account.data?.signInMethods}
										onSignOut={onSignOut}
									/>
								) : null}
								{section === "chat" ? (
									<section className="settings-section">
										<SettingsHeader title="Chat" />
										<NextSuggestionSettings />
										<NoticeSettingsSection />
									</section>
								) : null}
								{section === "privacy" ? (
									<>
										<TrainingConsentSettings />
										<ReplayChoiceSection />
									</>
								) : null}
								{section === "memory" ? <MemorySettings /> : null}
								{section === "archived" ? <ArchivedSettings /> : null}
								{section === "computer" ? <LocalDevicesSettings /> : null}
								{section === "support" ? <SupportSection /> : null}
								{section === "referral" ? (
									<ReferralSection admin={admin.data?.admin === true} />
								) : null}
								{section === "usage" ? (
									<UsageSection
										usesCloud={usesCloud}
										planConnected={
											account.data?.agentAccount.status === "connected"
										}
										grokConnected={
											(account.data?.xaiSubscription?.status ??
												"disconnected") !== "disconnected"
										}
									/>
								) : null}
								{section === "github" ? (
									<GithubSection
										loading={account.isPending}
										connected={githubConnected}
										projects={projects}
										onProjectAdded={onProjectAdded}
									/>
								) : null}
								{section === "import" && desktopSessions && onSessionReady ? (
									<CodingSessionsSettings onSessionReady={onSessionReady} />
								) : null}
								{section === "import" &&
								!(desktopSessions && onSessionReady) ? (
									<section className="settings-section">
										<SettingsHeader
											title="Import"
											description="Continue local agent sessions here."
											details="Copy the prompt into Claude Code, Codex, Cursor or another local agent (in the desktop app, pick the session instead). Your work is pushed to a ytimesy branch and a chat opens with the session's history."
										/>
										{account.isPending ? (
											<p className="settings-copy">Loading…</p>
										) : (
											<ContinueSessionCard githubConnected={githubConnected} />
										)}
										<PastImports />
									</section>
								) : null}
								{section === "project" ? (
									settingsProject ? (
										<ProjectPage
											key={settingsProject.id}
											project={settingsProject}
											projects={projects}
											onSelect={setSettingsProjectId}
											onSetUpEnvironment={onSetUpEnvironment}
										/>
									) : (
										<section className="settings-section">
											<SettingsHeader
												title="Project"
												description="Add a repository first."
											/>
										</section>
									)
								) : null}
								{section === "plugins" ? <Plugins /> : null}
								{section === "mods" ? <ModsSettings /> : null}
								{section === "mcp" ? <McpServers /> : null}
								{section === "agents" ? (
									<AgentsSection
										account={
											account.data?.agentAccount ?? { status: "disconnected" }
										}
										xaiSubscription={account.data?.xaiSubscription}
										replaceKeyId={replaceKeyId}
									/>
								) : null}
							</div>
						</ScrollArea.Viewport>
						<ScrollArea.Scrollbar
							orientation="vertical"
							className="settings-scrollbar"
						>
							<ScrollArea.Thumb className="settings-scroll-thumb" />
						</ScrollArea.Scrollbar>
					</ScrollArea.Root>
				</div>
			</section>
		</div>,
		document.body,
	);
}

/**
 * Settings > Project: one repository's settings, picked at the top. Every
 * part is a titled section over a card group, like the other pages.
 */
function ProjectPage({
	project,
	projects,
	onSelect,
	onSetUpEnvironment,
}: {
	project: Project;
	projects: readonly Project[];
	onSelect: (projectId: string) => void;
	onSetUpEnvironment?: (projectId: string) => void;
}) {
	// A project that is only a folder on a computer: the server holds nothing
	// of it, so no section that is about its cloud machines is asked or shown.
	const onComputer = isLocalProjectId(project.id);
	const folder = useLocalProjects().find(
		(entry) => entry.id === project.id,
	)?.folder;
	return (
		<>
			<section className="settings-section" aria-label="Project">
				<SettingsHeader
					title="Project"
					description={
						onComputer
							? "This project is only on your computer, so it has no cloud settings."
							: "Settings per repository."
					}
				/>
				<div className="settings-group">
					<div className="settings-row">
						<div className="settings-row-main">
							<span className="settings-row-icon">
								{onComputer ? (
									<Folder size={16} strokeWidth={1.5} />
								) : (
									<GithubMark size={16} />
								)}
							</span>
							<div className="settings-row-text">
								<span className="settings-row-title">
									{projectDisplayName(project)}
								</span>
								<span className="settings-row-meta">
									{onComputer
										? (folder ?? "On a computer")
										: `${project.fullName} · ${project.branch}`}
								</span>
							</div>
						</div>
						{projects.length > 1 ? (
							<div className="settings-row-actions">
								<MenuSelect
									value={project.id}
									onValueChange={onSelect}
									valueLabel="Switch project"
									options={projects.map((row) => ({
										value: row.id,
										label: projectDisplayName(row),
										title: row.fullName,
									}))}
									className="settings-project-select"
									align="end"
									aria-label="Project"
								/>
							</div>
						) : null}
					</div>
				</div>
			</section>
			{onComputer ? null : (
				<>
					<EnvironmentSettings
						projectId={project.id}
						onSetUpWithAgent={
							onSetUpEnvironment
								? () => onSetUpEnvironment(project.id)
								: undefined
						}
					/>
					<MachineSizeSettings projectId={project.id} />
					<NetworkAccessSettings projectId={project.id} />
				</>
			)}
			<DefaultBranchPushSettings
				projectId={project.id}
				branch={project.branch}
				folder={folder}
			/>
			{onComputer ? null : (
				<>
					{/* A folder's Super agent is the computer's own: the sidebar archives and restores it. */}
					<YModeSettings projectId={project.id} />
					<ProjectSecretsSection project={project} />
				</>
			)}
			<AccountSecretsSection />
			{onComputer ? null : <ProjectTrainingSettings projectId={project.id} />}
		</>
	);
}

function SettingsHeader({
	title,
	description,
	details,
	action,
}: {
	title: string;
	/** One short line. */
	description?: string;
	/** The fine print, shown as the description's tooltip. */
	details?: string;
	action?: ReactNode;
}) {
	return (
		<header className="settings-section-head">
			<div>
				<h3>{title}</h3>
				{description ? <p title={details}>{description}</p> : null}
			</div>
			{action}
		</header>
	);
}

/** Where to get help and follow the project: the community and the source. */
function SupportSection() {
	const links = [
		{
			href: DISCORD_URL,
			title: "Join our Discord",
			meta: "Ask questions, share feedback and meet other users.",
			label: "Open Discord",
			mark: <DiscordMark size={16} />,
		},
		{
			href: GITHUB_URL,
			title: "GitHub",
			meta: "Report issues and read the source.",
			label: "Open GitHub",
			mark: <GithubMark size={16} />,
		},
	];
	return (
		<section className="settings-section" aria-label="Support">
			<SettingsHeader
				title="Support"
				description="Get help and follow the project."
			/>
			<div className="settings-group">
				{links.map((link) => (
					<div key={link.href} className="settings-row">
						<div className="settings-row-main settings-identity">
							{link.mark}
							<div className="settings-row-text">
								<span className="settings-row-title">{link.title}</span>
								<span className="settings-row-meta">{link.meta}</span>
							</div>
						</div>
						<div className="settings-row-actions">
							<a
								className="settings-secondary settings-support-action"
								href={link.href}
								target="_blank"
								rel="noopener noreferrer"
							>
								{link.label}
							</a>
						</div>
					</div>
				))}
			</div>
		</section>
	);
}

function AccountSection({
	loading,
	error,
	onRetry,
	user,
	signInMethods,
	onSignOut,
}: {
	loading: boolean;
	error?: string;
	onRetry: () => void;
	user?: AccountView["user"];
	signInMethods?: readonly SignInMethod[];
	onSignOut: () => void;
}) {
	if (loading) return <p className="settings-copy">Loading account…</p>;
	if (error) return <ProblemLine text={error} onRetry={onRetry} />;
	const since = user?.createdAt ? memberSince(user.createdAt) : null;
	return (
		<div className="settings-account">
			<section className="settings-section">
				<SettingsHeader title="Account" description="Your ytimesy sign-in." />
				<div className="settings-group">
					<div className="settings-row">
						<div className="settings-row-main settings-identity">
							{user?.image ? (
								<img src={user.image} width={40} height={40} alt="" />
							) : (
								<span className="settings-initials" aria-hidden="true">
									{accountInitials(user ?? {})}
								</span>
							)}
							<div className="settings-row-text">
								<span className="settings-row-title">
									{accountDisplayName(user ?? {})}
								</span>
								{user?.email ? (
									<span className="settings-row-meta">{user.email}</span>
								) : null}
							</div>
						</div>
					</div>
					{since ? (
						<div className="settings-row">
							<span className="settings-row-title">Member since</span>
							<span className="settings-row-value">{since}</span>
						</div>
					) : null}
				</div>
			</section>
			{signInMethods?.length ? (
				<section className="settings-section" aria-label="Sign-in methods">
					<SettingsHeader
						title="Sign-in methods"
						description="Ways you can sign in."
					/>
					<ul className="settings-group">
						{signInMethods.map((method) => (
							<li key={method} className="settings-row">
								<div className="settings-row-main">
									<span className="settings-row-icon">
										{method === "github" ? (
											<GithubMark size={16} />
										) : method === "google" ? (
											<GoogleMark size={15} />
										) : (
											<Mail size={16} strokeWidth={1.5} />
										)}
									</span>
									<div className="settings-row-text">
										<span className="settings-row-title">
											{SIGN_IN_METHOD_LABELS[method]}
										</span>
										{method === "email" && user?.email ? (
											<span className="settings-row-meta">{user.email}</span>
										) : null}
									</div>
								</div>
								<span className="settings-badge" data-tone="ok">
									Linked
								</span>
							</li>
						))}
					</ul>
				</section>
			) : null}
			<section className="settings-section" aria-label="Session">
				<SettingsHeader title="Session" />
				<div className="settings-group">
					<div className="settings-row">
						<div className="settings-row-text">
							<span className="settings-row-title">Sign out</span>
							<span className="settings-row-meta">On this browser only.</span>
						</div>
						<div className="settings-row-actions">
							<button
								type="button"
								className="settings-secondary"
								onClick={onSignOut}
							>
								Sign out
							</button>
						</div>
					</div>
				</div>
			</section>
			<DeleteAccount email={user?.email} />
		</div>
	);
}

/** Google's "G" in its own colors (sign-in method row). */
function GoogleMark({ size = 16 }: { size?: number }) {
	return (
		<svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
			<path
				fill="#4285F4"
				d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82Z"
			/>
			<path
				fill="#34A853"
				d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24Z"
			/>
			<path
				fill="#FBBC05"
				d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29A11.97 11.97 0 0 0 0 12c0 1.94.46 3.77 1.29 5.38l3.98-3.09Z"
			/>
			<path
				fill="#EA4335"
				d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09C6.22 6.86 8.87 4.75 12 4.75Z"
			/>
		</svg>
	);
}

/** Permanent deletion behind a typed confirmation; signs out when done. */
function DeleteAccount({ email }: { email?: string | null }) {
	const [confirming, setConfirming] = useState(false);
	const [typed, setTyped] = useState("");
	const phrase = accountDeletionPhrase({ email });
	const confirmed = accountDeletionConfirmed({ email }, typed);
	const remove = useMutation({
		mutationFn: async () => {
			const response = await fetch("/api/account", {
				method: "DELETE",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ confirmation: typed }),
			});
			if (!response.ok) {
				const text = await response.text();
				let message = text;
				try {
					message = JSON.parse(text).error ?? text;
				} catch {}
				throw new Error(message || "Your account could not be deleted.");
			}
		},
		onSuccess: async () => {
			await clearChatCache();
			await authClient.signOut().catch(() => undefined);
			window.location.assign("/auth/sign-in");
		},
	});
	return (
		<div className="settings-group settings-danger-zone">
			<div className="settings-row">
				<div className="settings-row-text">
					<span className="settings-row-title">Delete account</span>
					<span
						className="settings-row-meta"
						title="Deletes your projects, chats, cloud machines, saved files and connections. Your GitHub repositories are not touched."
					>
						Permanent. Your GitHub repositories stay.
					</span>
				</div>
				{confirming ? null : (
					<div className="settings-row-actions">
						<button
							type="button"
							className="settings-danger"
							onClick={() => setConfirming(true)}
						>
							Delete account
						</button>
					</div>
				)}
				{confirming ? (
					<form
						className="settings-confirm"
						onSubmit={(event) => {
							event.preventDefault();
							if (confirmed && !remove.isPending) remove.mutate();
						}}
					>
						<label className="settings-field settings-confirm-field">
							<span>
								Type <strong>{phrase}</strong> to confirm. This cannot be
								undone.
							</span>
							<input
								autoComplete="off"
								spellCheck={false}
								value={typed}
								disabled={remove.isPending}
								onChange={(event) => setTyped(event.target.value)}
							/>
						</label>
						<div className="settings-row-actions">
							<button
								type="button"
								className="settings-secondary"
								disabled={remove.isPending}
								onClick={() => {
									setConfirming(false);
									setTyped("");
									remove.reset();
								}}
							>
								Cancel
							</button>
							<button
								type="submit"
								className="settings-danger"
								disabled={!confirmed || remove.isPending}
							>
								{remove.isPending ? "Deleting…" : "Delete permanently"}
							</button>
						</div>
					</form>
				) : null}
			</div>
			{remove.error ? <p role="alert">{shownError(remove.error)}</p> : null}
		</div>
	);
}

function GithubSection({
	loading,
	connected,
	projects,
	onProjectAdded,
}: {
	loading: boolean;
	connected: boolean;
	projects: readonly Project[];
	onProjectAdded: (project: Project) => void;
}) {
	const [adding, setAdding] = useState(false);
	const disconnect = useMutation({
		mutationFn: () =>
			requestJson<{ connected: boolean }>("/api/github/disconnect", {}),
		onSuccess: () => window.location.assign("/"),
	});
	const connect = useMutation({
		mutationFn: () => requestJson<{ url: string }>("/api/github/connect", {}),
		onSuccess: ({ url }) => window.location.assign(url),
	});
	if (loading) return <p className="settings-copy">Loading GitHub…</p>;
	return (
		<>
			<section className="settings-section">
				<SettingsHeader
					title="GitHub"
					description="Repository access for your projects."
				/>
				<div className="settings-group">
					<div className="settings-row">
						<div className="settings-row-main">
							<span className="settings-row-icon">
								<GithubMark size={16} />
							</span>
							<div className="settings-row-text">
								<span className="settings-row-title">ytimesy GitHub App</span>
								<span className="settings-row-meta">
									{connected
										? "Clones and pushes only the repositories you grant."
										: "Connect to add repositories."}
								</span>
							</div>
						</div>
						<div className="settings-row-actions">
							<span
								className="settings-badge"
								data-tone={connected ? "ok" : undefined}
							>
								{connected ? "Connected" : "Not connected"}
							</span>
							{connected ? (
								<button
									type="button"
									className="settings-secondary"
									disabled={disconnect.isPending}
									onClick={() => disconnect.mutate()}
								>
									{disconnect.isPending ? "Disconnecting…" : "Disconnect"}
								</button>
							) : (
								<button
									type="button"
									className="settings-primary"
									disabled={connect.isPending}
									onClick={() => connect.mutate()}
								>
									{connect.isPending ? "Opening GitHub…" : "Connect GitHub"}
								</button>
							)}
						</div>
					</div>
				</div>
				{disconnect.error || connect.error ? (
					<p role="alert">{shownError(disconnect.error ?? connect.error)}</p>
				) : null}
			</section>
			<section className="settings-section">
				<SettingsHeader
					title="Repositories"
					description="Projects you work on in ytimesy."
					action={
						connected ? (
							<button
								type="button"
								className="settings-secondary"
								onClick={() => setAdding((value) => !value)}
							>
								{adding ? "Done" : "Add repository"}
							</button>
						) : undefined
					}
				/>
				<ul className="settings-group">
					{projects.length ? (
						projects.map((project) => (
							<li key={project.id} className="settings-row">
								<div className="settings-row-main">
									<span className="settings-row-icon">
										<Folder size={16} strokeWidth={1.5} />
									</span>
									<div className="settings-row-text">
										<span className="settings-row-title">
											{projectDisplayName(project)}
										</span>
										<span className="settings-row-meta">
											{project.fullName}
										</span>
									</div>
								</div>
								<span className="settings-chip" title={project.branch}>
									{project.branch}
								</span>
							</li>
						))
					) : (
						<li className="settings-empty">
							{connected
								? "No repositories yet. Use Add repository to choose one."
								: "Connect GitHub above, then add a repository."}
						</li>
					)}
				</ul>
				{adding ? (
					<AddProjectForm
						variant="settings"
						onAdded={(project) => {
							setAdding(false);
							onProjectAdded(project);
						}}
					/>
				) : null}
			</section>
		</>
	);
}

const SECRET_KIND_LABELS: Record<ProjectSecretKind, string> = {
	runtime: "Runtime secret",
	environment: "Environment variable",
	build: "Build secret",
};

const SECRET_KIND_HINTS: Record<ProjectSecretKind, string> = {
	runtime: "API keys the code needs; hidden from the agent.",
	environment: "Non-sensitive settings the agent can read.",
	build: "Only during environment setup, e.g. registry tokens.",
};

function ProjectSecretsSection({ project }: { project?: Project }) {
	const listSecrets = useServerFn(listProjectSecretsFn);
	const saveSecret = useServerFn(saveProjectSecretFn);
	const deleteSecret = useServerFn(deleteProjectSecretFn);
	const [secrets, setSecrets] = useState<readonly PublicProjectSecret[]>([]);
	const [name, setName] = useState("");
	const [value, setValue] = useState("");
	const [kind, setKind] = useState<ProjectSecretKind>("runtime");
	const [adding, setAdding] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [loadFailed, setLoadFailed] = useState(false);
	const [busy, setBusy] = useState(false);

	const projectId = project?.id;
	const load = useCallback(() => {
		setLoadFailed(false);
		setError(null);
		if (!projectId) {
			setSecrets([]);
			return;
		}
		void listSecrets({ data: { projectId } })
			.then(setSecrets)
			.catch((cause: unknown) => {
				setLoadFailed(true);
				setError(shownError(cause, "Could not load secrets.") ?? null);
			});
	}, [listSecrets, projectId]);
	useEffect(load, [load]);

	async function onSave(event: FormEvent) {
		event.preventDefault();
		if (!project || busy) return;
		setBusy(true);
		setError(null);
		try {
			setSecrets(
				await saveSecret({
					data: { projectId: project.id, name, value, kind },
				}),
			);
			setLoadFailed(false);
			setName("");
			setValue("");
			setAdding(false);
		} catch (cause) {
			setError(shownError(cause, "Could not save secret.") ?? null);
		} finally {
			setBusy(false);
		}
	}

	/** The secret leaves the list at once; a failed removal brings it back. */
	async function onDelete(secretId: string) {
		if (!project || busy) return;
		const before = secrets;
		setBusy(true);
		setError(null);
		setSecrets(before.filter((secret) => secret.id !== secretId));
		try {
			setSecrets(
				await deleteSecret({
					data: { projectId: project.id, secretId },
				}),
			);
		} catch (cause) {
			setSecrets(before);
			setError(shownError(cause, "Could not remove secret.") ?? null);
		} finally {
			setBusy(false);
		}
	}

	if (!project) return null;

	return (
		<section className="settings-section">
			<SettingsHeader
				title="Secrets"
				description="Encrypted and never shown again."
				details="Environment variables and runtime secrets are loaded as environment variables for the agent and services. Runtime secret values (and common encodings of them) are redacted from what the model and this chat see on a best-effort basis, and commits containing them are refused. Build secrets are only passed to environment setup."
				action={
					<button
						type="button"
						className="settings-secondary"
						onClick={() => setAdding((open) => !open)}
					>
						{adding ? "Cancel" : "Add secret"}
					</button>
				}
			/>
			<ul className="settings-group">
				{secrets.length === 0 ? (
					// Not "No secrets yet" when nobody knows: the list was not read.
					<li className="settings-empty">
						{loadFailed ? "Secrets are not shown." : "No secrets yet."}
					</li>
				) : (
					secrets.map((secret) => (
						<li key={secret.id} className="settings-row">
							<div className="settings-row-text">
								<code className="settings-row-title">{secret.name}</code>
								<span className="settings-row-meta">
									{SECRET_KIND_LABELS[secret.kind]} · {secret.hint}
									{secret.imported ? (
										<span
											className="settings-badge settings-secret-imported"
											title="Read from your local .env when you continued an agent session. Check it, then save it again here or remove it."
										>
											Imported
										</span>
									) : null}
								</span>
							</div>
							<button
								type="button"
								className="settings-secondary"
								onClick={() => void onDelete(secret.id)}
								disabled={busy}
							>
								Remove
							</button>
						</li>
					))
				)}
			</ul>
			{adding ? (
				<form
					className="settings-group settings-form-grid"
					onSubmit={(event) => void onSave(event)}
				>
					<label className="settings-field">
						<span>Name</span>
						<input
							autoComplete="off"
							spellCheck={false}
							placeholder="DATABASE_URL"
							value={name}
							onChange={(event) => setName(event.target.value.toUpperCase())}
						/>
					</label>
					<div className="settings-field">
						<span>Type</span>
						<MenuSelect
							value={kind}
							disabled={busy}
							onValueChange={(next) => setKind(next as ProjectSecretKind)}
							valueLabel={SECRET_KIND_LABELS[kind]}
							options={(
								Object.entries(SECRET_KIND_LABELS) as [
									ProjectSecretKind,
									string,
								][]
							).map(([id, label]) => ({
								value: id,
								label,
								title: SECRET_KIND_HINTS[id],
							}))}
							aria-label="Secret type"
						/>
					</div>
					<label className="settings-field">
						<span>Value</span>
						<input
							type="password"
							autoComplete="off"
							spellCheck={false}
							placeholder="Value"
							value={value}
							onChange={(event) => setValue(event.target.value)}
						/>
					</label>
					<div className="settings-form-actions">
						<button
							type="submit"
							className="settings-primary"
							disabled={busy || !name.trim() || !value.trim()}
						>
							{busy ? "Saving…" : "Save secret"}
						</button>
					</div>
				</form>
			) : null}
			<ProblemLine text={error} onRetry={loadFailed ? load : undefined} />
		</section>
	);
}

function UsageSection({
	planConnected,
	grokConnected,
	usesCloud,
}: {
	planConnected: boolean;
	grokConnected: boolean;
	usesCloud: boolean;
}) {
	const loadClaude = useServerFn(getClaudeSubscription);
	const claude = useQuery({
		queryKey: ["claude-subscription"],
		queryFn: () => loadClaude(),
		staleTime: 30_000,
	});
	const claudeConnected =
		claude.data?.enabled === true &&
		(claude.data.status === "connected" || claude.data.status === "limited");
	return (
		<>
			<section className="settings-section">
				<SettingsHeader
					title="Usage"
					description="What you've used and when it resets."
				/>
				{planConnected ? <CodexSubscriptionUsage /> : null}
				{claudeConnected ? <ClaudeSubscriptionUsage /> : null}
				{grokConnected ? <GrokSubscriptionUsage /> : null}
				{planConnected || claudeConnected || grokConnected ? null : (
					<div className="settings-group settings-empty">
						Connect a plan in Agents to see its usage.
					</div>
				)}
			</section>
			{usesCloud || desktopBridge()?.chats?.usage ? (
				<UsageReport cloud={usesCloud} />
			) : null}
			{usesCloud ? <InfrastructureUsage /> : null}
		</>
	);
}

function AgentsSection({
	account,
	xaiSubscription,
	replaceKeyId,
}: {
	account: UserAgentAccount;
	xaiSubscription?: XaiSubscriptionView;
	replaceKeyId?: string;
}) {
	const queryClient = useQueryClient();
	const refreshAccount = () =>
		Promise.all(
			[
				["account"],
				["codex-subscription-usage"],
				["agent-model-catalog"],
				["model-connections"],
			].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
		);
	const signOut = useMutation({
		mutationFn: () =>
			requestJson<{ status: "disconnected" }>("/api/agent/account", {}),
		onSuccess: async () => {
			await refreshAccount();
		},
	});
	const claudeShown = useClaudeSubscriptionShown();
	const desktop = useInDesktopApp();
	const connected = account.status === "connected";
	const meta =
		account.status === "expired"
			? "Sign-in expired. Your chats are kept."
			: "Use your ChatGPT plan for Codex models.";
	return (
		<>
			{desktop ? (
				<p className="settings-copy">
					For chats that run in the cloud. The models on your computer are under
					This computer.
				</p>
			) : null}
			<SubscriptionAccountsSection
				connect={{
					// A connected plan is an account row; these rows only sign in.
					codex: connected ? null : (
						<SubscriptionConnectionRow
							name="Sign in to Codex"
							mark={null}
							meta={meta}
							hint={<DeviceCodeHint />}
							signedIn={false}
							badge={{ text: "Connected", ok: true }}
							signIn={
								<ChatgptSignIn
									label={
										account.status === "expired"
											? "Sign in again"
											: "Sign in with ChatGPT"
									}
									onConnected={() => void refreshAccount()}
									showHint={false}
								/>
							}
							onSignOut={() => signOut.mutateAsync()}
						/>
					),
					...(xaiSubscription
						? {
								grok: (
									<XaiConnectRow
										subscription={xaiSubscription}
										onChange={() => void refreshAccount()}
									/>
								),
							}
						: {}),
					...(claudeShown ? { claude: <ClaudeSubscriptionRow /> } : {}),
				}}
			/>
			<ModelConnections replaceKeyId={replaceKeyId} />
			<ModelFailoverSettings />
		</>
	);
}

/** Settings > Agents, Grok group: sign in, reconnect, or the retry note. Ready is an account row. */
function XaiConnectRow({
	subscription,
	onChange,
}: {
	subscription: XaiSubscriptionView;
	onChange: () => void;
}) {
	const disconnectXai = useServerFn(disconnectXaiSubscriptionFn);
	const status = subscription.status;
	if (status === "ready") return null;
	const needsSignIn = xaiSubscriptionNeedsSignIn(status);
	return (
		<SubscriptionConnectionRow
			name={needsSignIn ? "Sign in to Grok" : "Grok is retrying"}
			mark={null}
			meta={
				status === "disconnected"
					? "Use your SuperGrok or X subscription for Grok models."
					: xaiSubscriptionMessage(status)
			}
			metaTitle="Grok runs on your SuperGrok or X subscription, with no API bill. Usage counts against your plan's limits."
			signedIn={!needsSignIn}
			// A refused plan is retried by the next Grok turn, not by signing in.
			badge={{ text: "Retrying" }}
			signIn={
				<XaiSubscriptionSignIn
					label={status === "disconnected" ? "Sign in with xAI" : "Reconnect"}
					onConnected={onChange}
				/>
			}
			onSignOut={async () => {
				await disconnectXai({ data: {} });
				onChange();
			}}
		/>
	);
}

/** Secrets shared with every project; the agent saves one here when the user picks "all my projects". */
function AccountSecretsSection() {
	const listSecrets = useServerFn(listAccountSecretsFn);
	const deleteSecret = useServerFn(deleteAccountSecretFn);
	const [secrets, setSecrets] = useState<readonly PublicProjectSecret[]>([]);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		void listSecrets()
			.then(setSecrets)
			.catch(() => setSecrets([]));
	}, [listSecrets]);

	async function onDelete(secretId: string) {
		if (busy) return;
		setBusy(true);
		setError(null);
		try {
			setSecrets(await deleteSecret({ data: { secretId } }));
		} catch (cause) {
			setError(shownError(cause, "Could not remove secret.") ?? null);
		} finally {
			setBusy(false);
		}
	}

	if (!secrets.length) return null;

	return (
		<section className="settings-section">
			<SettingsHeader
				title="Shared with all projects"
				description="Saved when you chose “all my projects”. A project's own secret of the same name wins."
			/>
			<ul className="settings-group">
				{secrets.map((secret) => (
					<li key={secret.id} className="settings-row">
						<div className="settings-row-text">
							<code className="settings-row-title">{secret.name}</code>
							<span className="settings-row-meta">
								{SECRET_KIND_LABELS[secret.kind]} · {secret.hint}
							</span>
						</div>
						<button
							type="button"
							className="settings-secondary"
							onClick={() => void onDelete(secret.id)}
							disabled={busy}
						>
							Remove
						</button>
					</li>
				))}
			</ul>
			{error ? <p role="alert">{error}</p> : null}
		</section>
	);
}
