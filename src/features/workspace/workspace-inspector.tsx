import { Blocks, Check, ListTodo, MessageSquare, Plus, X } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { lazy, type ReactNode, Suspense, useEffect, useState } from "react";
import type { AgentProviderId } from "#/domain/agent-provider";
import type { CanvasThread } from "#/domain/canvas";
import { desktopBridge } from "#/domain/desktop-bridge";
import { localTerminalTabHiddenOnWeb } from "#/domain/local-terminal";
import type { FileChangeEntry } from "#/domain/session-item";
import type { WorkspaceDesktop } from "#/domain/workspace-desktop";
import type { CanvasFocus } from "../canvas/canvas-open-context";
import { ModPanelBody, useModSlots } from "../mods/mod-host";
import { DesktopInspector } from "./desktop-inspector";
import type { LocalChatFiles } from "./local-chat-files";
import type { PullRequestSummary } from "./pull-request-detail-query";
import type { PullRequestRepository } from "./pull-request-inspector";
import type { PullRequestChat } from "./pull-request-marks";
import type { PanelReference } from "./reference-click";
import { VIEW_ICONS } from "./view-icons";

// The Files, Canvas and Terminal panels load when first opened (the tab bar
// reads them ahead on hover and when idle, see `preloadInspectorPanels`).
const loadFilesInspector = () => import("./files-inspector");
const loadCanvasInspector = () => import("../canvas/canvas-inspector");
const loadTerminalInspector = () => import("./terminal-inspector");
const loadComputerTerminal = () => import("./local-terminal-inspector");
const loadDiffInspector = () => import("./diff-inspector");
const DiffInspector = lazy(() =>
	loadDiffInspector().then((module) => ({ default: module.DiffInspector })),
);
const FilesInspector = lazy(() =>
	loadFilesInspector().then((module) => ({ default: module.FilesInspector })),
);
const CanvasInspector = lazy(() =>
	loadCanvasInspector().then((module) => ({ default: module.CanvasInspector })),
);
const TerminalInspector = lazy(() =>
	loadTerminalInspector().then((module) => ({
		default: module.TerminalInspector,
	})),
);
const ComputerTerminal = lazy(loadComputerTerminal);

/** Fetches the code of the panels that load on first open. */
export function preloadInspectorPanels() {
	void Promise.all([
		loadFilesInspector(),
		loadDiffInspector(),
		loadCanvasInspector(),
		loadTerminalInspector(),
		loadComputerTerminal(),
	]).catch(() => undefined);
}

// The pull request and issue panels (code and styles) load when one opens.
const PullRequestInspector = lazy(() =>
	import("./pull-request-inspector").then((module) => ({
		default: module.PullRequestInspector,
	})),
);
const IssuesInspector = lazy(() =>
	import("./issues-inspector").then((module) => ({
		default: module.IssuesInspector,
	})),
);
// The built-in browser's tab (desktop app, chats on this computer): one lazy piece.
const BrowserTab = lazy(() =>
	import("./browser-inspector").then((module) => ({
		default: module.BrowserTab,
	})),
);
const panelLoading = (
	<section className="inspector-empty" aria-busy="true">
		<p>Loading…</p>
	</section>
);

export type ToolsView =
	| "files"
	| "diff"
	| "pr"
	| "issues"
	| "terminal"
	| "desktop"
	| "side"
	| "canvas"
	| "browser";
export type InspectorView = ToolsView | "overview";

const views = {
	files: {
		label: "Files",
		icon: VIEW_ICONS.files,
		title: "No files yet.",
		description: "The workspace tree will appear here.",
	},
	diff: {
		label: "Diff",
		icon: VIEW_ICONS.diff,
		title: "No changes yet.",
		description: "Changes from this turn will appear here.",
	},
	pr: {
		label: "Pull request",
		icon: VIEW_ICONS.pr,
		title: "No repository connected.",
		description:
			"Connect this project to a GitHub repository to review its pull requests here.",
	},
	issues: {
		label: "Issues",
		icon: VIEW_ICONS.issues,
		title: "No repository connected.",
		description:
			"Connect this project to a GitHub repository to work on its issues here.",
	},
	terminal: {
		label: "Terminal",
		icon: VIEW_ICONS.terminal,
		title: "No terminal connected.",
		description: "Start a workspace to use the terminal.",
	},
	desktop: {
		label: "Desktop",
		icon: VIEW_ICONS.desktop,
		title: "Shared desktop",
		description:
			"This is the desktop the agent uses for QA. You watch and control the same screen.",
	},
	side: {
		label: "Side chat",
		icon: VIEW_ICONS.side,
		title: "Side chat",
		description: "Open a chat first; the side chat talks beside it.",
	},
	browser: {
		label: "Browser",
		icon: VIEW_ICONS.browser,
		title: "Browser",
		description: "",
	},
	canvas: {
		label: "Canvas",
		icon: VIEW_ICONS.canvas,
		title: "No canvas yet.",
		description:
			"When an agent shares a design (mockups, options side by side, a flow), it opens here to review, annotate and compare.",
	},
} as const;

export function WorkspaceInspector({
	collapsed,
	activeView,
	onActiveViewChange,
	fileChanges = [],
	selectedFilePath,
	onSelectFilePath,
	desktop,
	desktopBusy,
	onStartDesktop,
	projectId,
	sessionId,
	harnessId,
	modelId,
	onReviewStarted,
	pullRequestChats,
	onOpenChat,
	overview,
	overviewIcon,
	pullRequest,
	pullRequestSummary,
	onViewIntent,
	sideChat,
	canvases = [],
	canvasFocus,
	onCanvasFocusChange,
	onCanvasCompose,
	onComputer = false,
	local,
	localPending = false,
	onOpenView,
	onBrowserIndicator,
	pullRequestReference,
	issueReference,
	onOpenReferenceChat,
	onOpenIssuePullRequest,
}: {
	/** A pull request clicked in the chat, shown in the Pull request tab instead of the chat's own. */
	pullRequestReference?: ShownReference;
	/** An issue clicked in the chat, shown in the Issues tab. */
	issueReference?: ShownReference;
	/** "Open its chat": switch to the chat that owns the shown pull request. */
	onOpenReferenceChat?: (chatId: string) => void;
	/** A pull request linked from the shown issue was opened. */
	onOpenIssuePullRequest?: (issue: PanelReference, number: number) => void;
	/** Where the chat runs, or which computer this is, is still being read. */
	localPending?: boolean;
	/** Opens the panel on a view (the agent's navigation opened a page). */
	onOpenView?: (view: ToolsView) => void;
	/** The agent uses the browser where the person does not see it: show the indicator (or hide it). */
	onBrowserIndicator?: (shown: boolean) => void;
	/** The chat runs on a computer: its cloud desktop is not offered; its Terminal is a shell on that computer (the app only). */
	onComputer?: boolean;
	/** Set when this window is the computer the chat runs on: Files reads its worktree here. */
	local?: LocalChatFiles;
	/** The chat's canvases (canvas.ts), shown in the Canvas tab. */
	canvases?: readonly CanvasThread[];
	/** The canvas and revision the Canvas tab shows; the latest when absent. */
	canvasFocus?: CanvasFocus;
	onCanvasFocusChange?: (focus: CanvasFocus) => void;
	/** Puts a canvas's notes or prompt in the chat's message box (not sent). */
	onCanvasCompose?: (text: string, mode: "append" | "replace") => void;
	/** The side chat beside Main, shown in the Side chat tab. */
	sideChat?: ReactNode;
	/** The pointer or focus reached a view's entry: it may open next. */
	onViewIntent?: (view: ToolsView) => void;
	collapsed: boolean;
	activeView: InspectorView;
	onActiveViewChange: (view: InspectorView) => void;
	fileChanges?: readonly FileChangeEntry[];
	selectedFilePath?: string;
	onSelectFilePath?: (path: string) => void;
	desktop: WorkspaceDesktop;
	desktopBusy: boolean;
	onStartDesktop: () => void;
	projectId?: string;
	sessionId?: string;
	harnessId?: AgentProviderId;
	modelId?: string;
	/** Opens the new chat a pull-request review started. */
	onReviewStarted?: (sessionId: string) => void;
	pullRequestChats?: ReadonlyMap<string, PullRequestChat>;
	onOpenChat?: (chatId: string) => void;
	overview: ReactNode;
	/** The Overview tab's icon when the chat has its own (Y²'s mark). */
	overviewIcon?: ReactNode;
	pullRequest?: PullRequestRepository;
	/** What the Overview knows about pullRequest.number, painted before its details load. */
	pullRequestSummary?: PullRequestSummary;
}) {
	const [linkedPull, setLinkedPull] = useState<{
		repositoryId: number;
		number: number;
	} | null>(null);
	const linkedNumber =
		linkedPull?.repositoryId === pullRequest?.repositoryId
			? linkedPull?.number
			: undefined;
	// The tab it opens on (a saved panel) is open from the server's render.
	const [openedViews, setOpenedViews] = useState<ToolsView[]>(() =>
		activeView === "overview" ? [] : [activeView],
	);
	useEffect(() => {
		if (activeView !== "overview")
			setOpenedViews((current) =>
				current.includes(activeView) ? current : [...current, activeView],
			);
	}, [activeView]);
	const currentView = activeView === "overview" ? null : views[activeView];
	// The built-in browser belongs to the app on the computer the chat runs on.
	const browserOffered = Boolean(local && sessionId);
	// Mods' right-panel tabs: always offered; one shows instead of the built-in view while picked.
	const modPanelTabs = useModSlots().panelTabs;
	const [modTab, setModTab] = useState<string | null>(null);
	const shownModTab =
		modTab && modPanelTabs.some((tab) => tab.key === modTab) ? modTab : null;
	const offered = (Object.keys(views) as ToolsView[]).filter(
		(view) =>
			(!onComputer || view !== "desktop") &&
			(view !== "browser" || browserOffered),
	);
	return (
		<aside
			id="workspace-inspector"
			className="workspace-inspector"
			data-slot="right-panel"
			aria-label="Workspace inspector"
			inert={collapsed}
			aria-hidden={collapsed}
		>
			<div className="inspector-toolbar">
				<div className="inspector-tabs" data-slot="right-panel-tabs">
					<button
						type="button"
						data-control="right-panel-overview"
						aria-pressed={!shownModTab && activeView === "overview"}
						onClick={() => {
							setModTab(null);
							onActiveViewChange("overview");
						}}
					>
						{overviewIcon ?? <ListTodo size={16} />}
						Overview
					</button>
					{openedViews
						.filter((view) => offered.includes(view))
						.map((view) => (
							<div
								className={
									onComputer && view === "terminal"
										? `inspector-side-tab ${localTerminalTabHiddenOnWeb}`
										: "inspector-side-tab"
								}
								key={view}
								data-slot="right-panel-tab"
								data-tab={view}
								data-active={!shownModTab && activeView === view}
							>
								<button
									type="button"
									key={view}
									aria-pressed={!shownModTab && activeView === view}
									onPointerEnter={() => onViewIntent?.(view)}
									onClick={() => {
										setModTab(null);
										onActiveViewChange(view);
									}}
								>
									<TabIcon view={view} />
									{views[view].label}
								</button>
								<button
									type="button"
									className="inspector-side-close"
									aria-label={`Close ${views[view].label}`}
									onClick={() => {
										setOpenedViews((current) =>
											current.filter((item) => item !== view),
										);
										// A closed browser tab frees its page (a hidden one stays).
										if (view === "browser" && sessionId)
											desktopBridge()?.browser?.close(sessionId);
										// A closed terminal ends its shell (a hidden one keeps running).
										if (view === "terminal" && onComputer && sessionId)
											desktopBridge()?.terminal?.close(sessionId);
										if (activeView === view) onActiveViewChange("overview");
									}}
								>
									<X size={14} />
								</button>
							</div>
						))}
					{modPanelTabs.map(({ key, slot }) => (
						<div
							className="inspector-side-tab"
							key={key}
							data-slot="right-panel-tab"
							data-mod-tab={key}
							data-active={shownModTab === key}
						>
							<button
								type="button"
								aria-pressed={shownModTab === key}
								onClick={() => setModTab(key)}
							>
								<Blocks size={16} strokeWidth={1.5} />
								{slot.title}
							</button>
						</div>
					))}
					<DropdownMenu.Root
						onOpenChange={(open) => {
							// Most of the menu's views need the chat's machine: wake it now.
							if (open) onViewIntent?.("terminal");
						}}
					>
						<DropdownMenu.Trigger asChild>
							<button
								type="button"
								className="inspector-new-tab"
								data-control="right-panel-new-tab"
								aria-label="Open workspace view"
							>
								<Plus size={16} />
							</button>
						</DropdownMenu.Trigger>
						<DropdownMenu.Portal>
							<DropdownMenu.Content
								className="recovery-menu inspector-view-menu"
								sideOffset={6}
								align="start"
							>
								{offered
									// A computer's terminal is the desktop app's (its menu opens after hydration).
									.filter(
										(view) =>
											view !== "terminal" ||
											!onComputer ||
											Boolean(desktopBridge()?.terminal),
									)
									.map((view) => {
										const Icon = views[view].icon;
										const active = activeView === view;
										return (
											<DropdownMenu.Item
												key={view}
												data-selected={active || undefined}
												onFocus={() => onViewIntent?.(view)}
												onSelect={() => onActiveViewChange(view)}
											>
												<Icon size={16} strokeWidth={1.5} aria-hidden="true" />
												<span className="menu-row-label">
													{views[view].label}
												</span>
												<span className="menu-row-check">
													{active ? (
														<Check
															size={14}
															strokeWidth={1.5}
															aria-hidden="true"
														/>
													) : null}
												</span>
											</DropdownMenu.Item>
										);
									})}
							</DropdownMenu.Content>
						</DropdownMenu.Portal>
					</DropdownMenu.Root>
				</div>
			</div>
			{browserOffered && sessionId ? (
				<Suspense fallback={activeView === "browser" ? panelLoading : null}>
					<BrowserTab
						key={sessionId}
						chatId={sessionId}
						shown={activeView === "browser"}
						active={!collapsed}
						view={shownModTab ? "mod" : activeView}
						onOpen={() => {
							setModTab(null);
							(onOpenView ?? onActiveViewChange)("browser");
						}}
						{...(onBrowserIndicator ? { onIndicator: onBrowserIndicator } : {})}
					/>
				</Suspense>
			) : null}
			{shownModTab ? (
				<ModPanelBody slotKey={shownModTab} />
			) : activeView === "overview" ? (
				overview
			) : activeView === "browser" && browserOffered ? null : activeView ===
					"files" &&
				onComputer &&
				!local ? (
				<section className="files-inspector" aria-label="Files">
					<p className="diff-preview-empty">
						Open this chat in ytimesy on the computer it runs on to browse its
						files.
					</p>
				</section>
			) : activeView === "files" ? (
				<Suspense fallback={panelLoading}>
					<FilesInspector
						local={local}
						changes={fileChanges}
						selectedPath={selectedFilePath}
						onSelectPath={onSelectFilePath ?? (() => undefined)}
						projectId={projectId}
						sessionId={sessionId}
						active={!collapsed && activeView === "files"}
					/>
				</Suspense>
			) : activeView === "diff" && fileChanges.length > 0 ? (
				<Suspense fallback={panelLoading}>
					<DiffInspector
						renderedPreview={!onComputer}
						local={local}
						changes={fileChanges}
						selectedPath={selectedFilePath}
						projectId={projectId}
						sessionId={sessionId}
					/>
				</Suspense>
			) : activeView === "pr" && pullRequestReference ? (
				<Suspense fallback={panelLoading}>
					<PullRequestInspector
						key={`reference:${pullRequestReference.repositoryId}:${pullRequestReference.number}:${pullRequestReference.at}`}
						repository={pullRequestReference}
						projectId={pullRequestReference.projectId}
						harnessId={harnessId}
						modelId={modelId}
						currentSessionId={sessionId}
						onReviewStarted={onReviewStarted}
						pullRequestChats={pullRequestChats}
						onOpenChat={onOpenChat}
						headerActions={
							pullRequestReference.ownerChat ? (
								<button
									type="button"
									className="pr-ghost"
									title={pullRequestReference.ownerChat.title}
									onClick={() => {
										const owner = pullRequestReference.ownerChat;
										if (owner) onOpenReferenceChat?.(owner.id);
									}}
								>
									<MessageSquare size={14} aria-hidden="true" />
									Open its chat
								</button>
							) : null
						}
					/>
				</Suspense>
			) : activeView === "pr" && pullRequest ? (
				<Suspense fallback={panelLoading}>
					<PullRequestInspector
						key={`${pullRequest.repositoryId}:${linkedNumber ?? pullRequest.number ?? ""}`}
						repository={{
							...pullRequest,
							number: linkedNumber ?? pullRequest.number,
						}}
						summary={pullRequestSummary}
						projectId={projectId}
						harnessId={harnessId}
						modelId={modelId}
						currentSessionId={sessionId}
						onReviewStarted={onReviewStarted}
						pullRequestChats={pullRequestChats}
						onOpenChat={onOpenChat}
					/>
				</Suspense>
			) : activeView === "issues" && issueReference ? (
				<Suspense fallback={panelLoading}>
					<IssuesInspector
						key={`reference:${issueReference.repositoryId}:${issueReference.number}:${issueReference.at}`}
						repository={issueReference}
						initialIssue={issueReference.number}
						projectId={issueReference.projectId}
						harnessId={harnessId}
						modelId={modelId}
						onChatStarted={onReviewStarted}
						onOpenPullRequest={(number) =>
							onOpenIssuePullRequest?.(issueReference, number)
						}
					/>
				</Suspense>
			) : activeView === "issues" && pullRequest ? (
				<Suspense fallback={panelLoading}>
					<IssuesInspector
						key={pullRequest.repositoryId}
						repository={pullRequest}
						projectId={projectId}
						harnessId={harnessId}
						modelId={modelId}
						onChatStarted={onReviewStarted}
						onOpenPullRequest={(number) => {
							setLinkedPull({ repositoryId: pullRequest.repositoryId, number });
							onActiveViewChange("pr");
						}}
					/>
				</Suspense>
			) : activeView === "canvas" ? (
				<Suspense fallback={panelLoading}>
					<CanvasInspector
						canvases={canvases}
						focus={canvasFocus}
						onFocusChange={onCanvasFocusChange ?? (() => undefined)}
						onCompose={onCanvasCompose}
					/>
				</Suspense>
			) : activeView === "side" && sideChat ? (
				sideChat
			) : activeView === "desktop" && !collapsed ? (
				<DesktopInspector
					key={`${projectId ?? ""}:${sessionId ?? ""}`}
					desktop={desktop}
					busy={desktopBusy}
					projectId={projectId}
					sessionId={sessionId}
					onStart={onStartDesktop}
					active
				/>
			) : activeView === "terminal" && onComputer ? (
				<Suspense fallback={panelLoading}>
					<ComputerTerminal local={local} pending={localPending} />
				</Suspense>
			) : activeView === "terminal" ? (
				<Suspense fallback={panelLoading}>
					<TerminalInspector
						key={`${projectId ?? ""}:${sessionId ?? ""}`}
						projectId={projectId}
						sessionId={sessionId}
						active={!collapsed && activeView === "terminal"}
					/>
				</Suspense>
			) : currentView ? (
				<section
					className="inspector-empty"
					data-kind={activeView}
					aria-live="polite"
				>
					<h2>{currentView.title}</h2>
					<p>{currentView.description}</p>
				</section>
			) : null}
		</aside>
	);
}

/** A clicked pull request or issue; `at` reopens it when clicked again. */
export type ShownReference = PanelReference & { readonly at: number };

function TabIcon({ view }: { view: ToolsView }) {
	const Icon = views[view].icon;
	return <Icon size={16} aria-hidden="true" />;
}
