import { useQuery } from "@tanstack/react-query";
import {
	Archive,
	BookMarked,
	Check,
	ChevronRight,
	CircleDot,
	Clock3,
	Cloud,
	Cpu,
	GitMerge,
	GitPullRequest,
	GitPullRequestClosed,
	GitPullRequestDraft,
	Laptop,
	Loader,
	MessageCircleQuestion,
	PanelLeft,
	Pencil,
	Pin,
	Plus,
	Search,
	TriangleAlert,
	WifiOff,
	X,
} from "lucide-react";
import { Tooltip as TooltipPrimitive } from "radix-ui";
import {
	type CSSProperties,
	lazy,
	type ReactNode,
	Suspense,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { BrandLink } from "#/components/brand/brand-link";
import { Wordmark } from "#/components/brand/wordmark";
import { MatrixDotLoader } from "#/components/ui/matrix-dot-loader";
import { MenuSelect } from "#/components/ui/menu-select";
import { CHAT_TITLE_MAX } from "#/domain/chat-title";
import { titleWithShortcut } from "#/domain/keyboard-shortcuts";
import { isLocalProjectId } from "#/domain/local-chat-reads";
import { localConnection } from "#/domain/local-connection";
import {
	computerTitle,
	historyNote,
	isFolderGroup,
	type LocalThreadRow,
} from "#/domain/local-thread-list";
import { threadListInput } from "#/domain/mod-part-inputs";
import { modelDisplayName } from "#/domain/model-display";
import {
	mayBePinned,
	type SavedPins,
	savedPinsCookie,
} from "#/domain/pinned-chats-cookie";
import { type Project, projectDisplayName } from "#/domain/projects";
import { isTurnRunning, type SessionTurnStatus } from "#/domain/session-item";
import {
	type SidebarChatStatus,
	type SidebarPullRequest,
	sidebarChatStatus,
	sidebarChatStatusLabel,
	sidebarChatUnread,
} from "#/domain/sidebar-chat-status";
import {
	CHAT_SEEN_SINCE_STORAGE_KEY,
	CHAT_SEEN_STORAGE_KEY,
	chatRunsOnComputer,
	compactRelativeAge,
	newChatIsActive,
	type ProjectChats,
	parseSeenChatKeys,
	parseSeenSince,
	pinnedChatStorageValue,
	projectColor,
	recentSidebarChats,
	recentY2Chats,
	SIDEBAR_PINNED_CHATS_KEY,
	type SidebarChat,
	type SidebarStatusGroup,
	seenChatStorageValue,
	sidebarChatIsRunning,
	sidebarChatSeenKey,
	sidebarStatusGroup,
	togglePinnedChatIds,
	trimmedSeenChatKeys,
} from "#/domain/sidebar-chats";
import {
	threadSections,
	type Y2Row,
	y2NeedsYouLabel,
	y2Rows,
} from "#/domain/sidebar-tree";
import {
	DEFAULT_SIDEBAR_VIEW,
	projectThreadGroups,
	SIDEBAR_VIEW_STORAGE_KEY,
	type SidebarView,
	sidebarViewStorageValue,
	sortThreadRows,
	uniqueThreadRows,
} from "#/domain/sidebar-view";
import {
	isPrimarySuperAgent,
	superAgentLabel,
	superAgentMeta,
} from "#/domain/super-agents";
import { threadColor } from "#/domain/thread-color";
import { threadLabel } from "#/domain/thread-label";
import {
	accountDisplayName,
	accountInitials,
} from "#/domain/workspace-settings";
import { SUPER_AGENT_NAME, superAgentChatId } from "#/domain/y-squared";
import { useLocalChats } from "#/features/local-devices/use-local-chats";
import {
	dropFirstPaintStyles,
	FIRST_PAINT_ROWS_SCRIPT,
	useFirstPaint,
} from "../app/first-paint";
import { useShortcutHint } from "../app/keyboard-shortcuts";
import { SessionsFoundCard } from "../local-import/sessions-found-card";
import { ModPageNavItems } from "../mods/mod-full-page";
import { ModSidebarSections } from "../mods/mod-host";
import { modPage } from "../mods/mod-page";
import { ModPart } from "../mods/mod-parts";
import { ModThreadRowExtras } from "../mods/mod-small-slots";
import { requestJson } from "../projects/api";
import {
	chatModelLogoProvider,
	ModelProviderLogo,
} from "../sessions/model-provider-logo";
import {
	useShownChatModels,
	withShownModel,
} from "../sessions/shown-chat-model";
import {
	AddSuperAgentButton,
	SuperAgentSettingsButton,
} from "../super-agents/super-agent-editor";
import { useInlineRename } from "./inline-rename";
import { SidebarSearchField } from "./sidebar-search-field";
import type { BodyAnswer } from "./sidebar-search-lazy";
import { SidebarViewMenu } from "./sidebar-view-menu";
import { threadCardData } from "./thread-card-data";
import { ThreadHoverCard } from "./thread-hover-card";
import { ThreadMark } from "./thread-mark";
import { YSquaredMark } from "./y-squared-mark";

/** The Threads list's groups, in order: what needs the person comes first. */
const THREAD_GROUPS: readonly {
	readonly status: SidebarStatusGroup;
	readonly label: string;
}[] = [
	{ status: "needs-you", label: "Needs you" },
	{ status: "working", label: "Working" },
	{ status: "done", label: "Recently finished" },
];

/** Who is signed in, as the account button shows them. */
export type SidebarAccount = {
	readonly name?: string | null;
	readonly email?: string | null;
	readonly image?: string | null;
};

interface ProjectSidebarProps {
	/** The desktop app's own chats with no project (src/domain/local-thread-list.ts): they join the Threads list as ordinary rows. */
	localRows?: readonly LocalThreadRow[];
	/** Archives a chat that lives only on this computer: kept here, off the list. */
	onArchiveLocal?: (chatId: string) => void;
	/** Archives a Super agent: its row leaves the list, its chat is kept and can be restored. */
	onArchiveSuperAgent?: (input: {
		readonly id: string;
		readonly projectId: string;
		readonly label: string;
	}) => void;
	/** Saves the person's own title for a chat held on this computer. */
	onRenameChat?: (chatId: string, title: string) => void;
	/** The chats that can be renamed here (this computer's own). */
	renameableChatIds?: ReadonlySet<string>;
	/** A local-only user in a browser: the Computers section lists their computers' chats, read live from each. */
	computersLive?: boolean;
	projects: Project[];
	projectsLoading: boolean;
	selectedProjectId?: string;
	onSelectProject: (id: string) => void;
	expanded: boolean;
	onToggle: () => void;
	onAddProject: () => void;
	chats: readonly SidebarChat[];
	selectedChatId?: string;
	busyChatIds?: readonly string[];
	openTurnStatus?: SessionTurnStatus;
	hasUserMessage?: boolean;
	onSelectChat?: (id: string) => void;
	/** Opens the chat with its pull request in ytimesy's own review panel. */
	onOpenChatPullRequest?: (
		projectId: string | undefined,
		chatId: string,
	) => void;
	onNewChat: (projectId?: string) => void;
	onDeleteChat?: (id: string) => void;
	/** Whether a listed chat can be archived here (a browser cannot archive a chat on a computer). */
	canArchiveChat?: (chatId: string) => boolean;
	onDeleteProject?: (id: string) => void;
	onOpenSettings?: () => void;
	/** Every project's chats, for the Recent list and ordering projects by activity. */
	projectChats?: readonly ProjectChats<Project>[];
	/** Opens a chat that may belong to another project (the Recent list). */
	onSelectChatInProject?: (projectId: string, chatId: string) => void;
	/** Opens the full-page Pull requests or Issues view across every connected repository. */
	onOpenWorkItems?: (kind: "pull-requests" | "issues") => void;
	/** Which of those pages is open. */
	workItemsActive?: "pull-requests" | "issues" | null;
	/** What waits on the signed-in user in each: the badge. Zero shows none. */
	waitingOnYou?: { readonly pullRequests: number; readonly issues: number };
	/** Reads the page ahead when the pointer or focus reaches its entry. */
	onWorkItemsIntent?: () => void;
	/** Opens the full-page Memory view (graph and list). */
	onOpenMemory?: () => void;
	memoryActive?: boolean;
	/** The pointer or focus reached a chat: it may open next. */
	onChatIntent?: (chatId: string) => void;
	/** The pointer or focus reached another project: it may open next. */
	onProjectIntent?: (projectId: string) => void;
	/** The pointer or focus reached Memory: it may open next. */
	onMemoryIntent?: () => void;
	/** When the server rendered the page: relative times hydrate from it. */
	renderedAtMs?: number;
	/** The threads this browser may have pinned, as the server read them; null or absent: unknown. */
	savedPins?: SavedPins;
	/** The signed-in user as the page loaded, until the account read answers. */
	account?: SidebarAccount;
}

const NO_LOCAL_ROWS: readonly LocalThreadRow[] = [];
const NO_PROJECT_CHATS: readonly ProjectChats<Project>[] = [];

/** The web's Computers section for a local-only user: loaded only for one (never in the desktop app). */
const ComputersSection = lazy(() => import("./computers-section"));

/** Fired on window to open and focus the Threads search (the keyboard shortcut). */
export const FOCUS_SIDEBAR_SEARCH_EVENT = "ytimesy:focus-sidebar-search";
const SEARCH_RESULTS_ID = "sidebar-search-results";
const NO_BODY: BodyAnswer = { hits: new Map(), indexing: false };
type SearchApi = typeof import("./sidebar-search-lazy");
/** What a row shows of the open search: the words to mark, why it matched. */
type RowSearch = {
	readonly api: SearchApi;
	readonly words: readonly string[];
	readonly match: import("#/domain/sidebar-search").SearchMatch;
	readonly active: boolean;
};

export function ProjectSidebar({
	localRows = NO_LOCAL_ROWS,
	onArchiveLocal,
	onArchiveSuperAgent,
	onRenameChat,
	renameableChatIds,
	computersLive = false,
	projects,
	projectsLoading,
	selectedProjectId,
	onSelectProject,
	expanded,
	onToggle,
	onAddProject,
	chats,
	selectedChatId,
	busyChatIds = [],
	openTurnStatus,
	hasUserMessage = false,
	onSelectChat,
	onOpenChatPullRequest,
	onNewChat,
	onDeleteChat,
	canArchiveChat,
	onDeleteProject,
	onOpenSettings,
	projectChats = NO_PROJECT_CHATS,
	onSelectChatInProject,
	onOpenWorkItems,
	workItemsActive = null,
	waitingOnYou,
	onWorkItemsIntent,
	onOpenMemory,
	memoryActive = false,
	onChatIntent,
	onProjectIntent,
	onMemoryIntent,
	renderedAtMs,
	savedPins = null,
	account,
}: ProjectSidebarProps) {
	const localState = useLocalChats();
	const sidebarToggle = useRef<HTMLButtonElement>(null);
	const leftToggle = useRef<HTMLButtonElement>(null);
	const sidebarHint = useShortcutHint("toggleSidebar");
	const newChatHint = useShortcutHint("newChat");
	const searchHint = useShortcutHint("searchSidebar");
	const shownModels = useShownChatModels();
	const [nowMs, setNowMs] = useState(() => renderedAtMs ?? Date.now());
	const rename = useInlineRename((chatId, title) =>
		onRenameChat?.(chatId, title),
	);
	const firstPaint = useFirstPaint();
	const [seenKeys, setSeenKeys] = useState<readonly string[]>(() =>
		parseSeenChatKeys(readStorage(CHAT_SEEN_STORAGE_KEY)),
	);
	// Replies from before this browser tracked seen chats count as read.
	const [seenSinceMs] = useState<number | null>(() => {
		if (typeof window === "undefined") return null;
		const stored = parseSeenSince(readStorage(CHAT_SEEN_SINCE_STORAGE_KEY));
		if (stored !== null) return stored;
		const now = Date.now();
		writeStorage(CHAT_SEEN_SINCE_STORAGE_KEY, String(now));
		return now;
	});
	const [pinnedChatIds, setPinnedChatIds] = useState(
		firstPaint.choices.pinnedChatIds,
	);
	// Until hydrated this renders the server's markup: no pins, folds or
	// unread marks. The first-paint script shows the saved
	// choices meanwhile (src/features/app/first-paint.ts).
	const hydrated = firstPaint.hydrated;
	// The next page load draws only the settled threads that are pinned.
	useEffect(() => {
		document.cookie = savedPinsCookie(pinnedChatIds);
	}, [pinnedChatIds]);
	const shownPinnedIds = hydrated ? pinnedChatIds : [];
	const shownSeenKeys = hydrated ? seenKeys : [];
	const shownSeenSinceMs = hydrated ? seenSinceMs : null;
	// The Threads list's arrangement: the server and the first client render
	// use the default; the saved choice shows from the first paint on
	// (src/features/app/first-paint.ts).
	const [savedView, setSavedView] = useState<SidebarView>(
		firstPaint.choices.sidebarView,
	);
	const view = hydrated ? savedView : DEFAULT_SIDEBAR_VIEW;
	function chooseView(next: SidebarView) {
		setSavedView(next);
		writeStorage(SIDEBAR_VIEW_STORAGE_KEY, sidebarViewStorageValue(next));
	}
	// The open project's chats are the freshest list; the others come from projectChats.
	const groups = useMemo(
		() =>
			projects.map((project) => ({
				project,
				chats:
					project.id === selectedProjectId
						? chats
						: (projectChats.find((group) => group.project.id === project.id)
								?.chats ?? []),
			})),
		[projects, chats, projectChats, selectedProjectId],
	);
	const [settledExpanded, setSettledExpanded] = useState(false);
	const [expandedProjectIds, setExpandedProjectIds] = useState<
		readonly string[]
	>([]);
	// The Threads list shows every project's threads, or one project's.
	// By name: a folder this computer's chats live in is filterable too, and
	// one name (the same folder under several paths) is one entry.
	const [filterName, setFilterName] = useState<string | null>(null);
	const filterProject = projects.find(
		(project) => projectDisplayName(project) === filterName,
	);
	const filterNames = useMemo(
		() => [
			...new Set([
				...projects.map((project) => projectDisplayName(project)),
				...localRows
					.map((row) => projectDisplayName(row.project))
					.sort((a, b) => a.localeCompare(b)),
			]),
		],
		[projects, localRows],
	);
	// Super agents (the Y² chats) are one row per project with Y on; every
	// other chat is a thread in the one Threads list, newest activity first
	// (pins on top), the project named on its row.
	const y2Chats = useMemo(() => recentY2Chats(groups), [groups]);
	const allThreads = useMemo(
		() => recentSidebarChats(groups, shownPinnedIds),
		[groups, shownPinnedIds],
	);
	// Every thread, this computer's own too, newest activity first (pins on
	// top); the Super agent rows count only the real ones (allThreads).
	const listedThreads = useMemo(
		() =>
			uniqueThreadRows(
				localRows.length
					? sortThreadRows(
							[...allThreads, ...localRows],
							"activity",
							shownPinnedIds,
						)
					: allThreads,
			),
		[allThreads, localRows, shownPinnedIds],
	);
	const threadRows = useMemo(
		() =>
			filterName
				? listedThreads.filter(
						(row) => projectDisplayName(row.project) === filterName,
					)
				: listedThreads,
		[listedThreads, filterName],
	);
	// A mod that draws the thread list (mod-parts.ts) sees these rows and
	// opens a thread as a click on its row does.
	const superAgentsForMods = () => [
		...yRows.map(({ chat, project, working, needsYou }) => {
			const own = chatStatus(chat);
			const agent = superAgentOf(project, chat.id);
			const name = projectDisplayName(project);
			return {
				id: chat.id,
				title: agent ? superAgentLabel(agent, name) : name,
				project: name || null,
				status:
					needsYou || own === "needs-you"
						? "needs-you"
						: working || own === "working"
							? "working"
							: "done",
			};
		}),
		// One that has not run or loaded yet is listed too: its row is there.
		...yPending.flatMap((project) => {
			const id = superAgentChatId(project);
			const name = projectDisplayName(project);
			return id
				? [{ id, title: name, project: name || null, status: "done" }]
				: [];
		}),
	];
	const modThreads = () =>
		threadListInput(
			threadRows.map(({ chat, project }) => ({
				chat,
				project: projectDisplayName(project) || null,
				status: chatStatus(chat),
			})),
			{
				selectedId: selectedChatId ?? null,
				pinnedIds: shownPinnedIds,
				superAgents: superAgentsForMods(),
			},
		);
	const openThreadForMod = (id: string) => {
		const project =
			listedThreads.find((candidate) => candidate.chat.id === id)?.project ??
			yRows.find((candidate) => candidate.chat.id === id)?.project ??
			yPending.find((candidate) => superAgentChatId(candidate) === id);
		if (!project) return false;
		if (
			!isFolderGroup(project) &&
			project.id !== selectedProjectId &&
			onSelectChatInProject
		)
			onSelectChatInProject(project.id, id);
		else onSelectChat?.(id);
		return true;
	};
	const forMods = useRef({ list: modThreads, open: openThreadForMod });
	forMods.current = { list: modThreads, open: openThreadForMod };
	useEffect(
		() =>
			modPage.setThreads({
				list: () => forMods.current.list(),
				superAgents: () => forMods.current.list().superAgents,
				open: (id) => forMods.current.open(id),
			}),
		[],
	);
	// The Threads search: client-only state (the server renders it closed).
	// The typed text lives in the field; `query` is what has settled.
	const [searchOpen, setSearchOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [searchApi, setSearchApi] = useState<SearchApi | null>(null);
	const [body, setBody] = useState<BodyAnswer>(NO_BODY);
	const [searchActive, setSearchActive] = useState(0);
	const searchInput = useRef<HTMLInputElement>(null);
	const searchToggle = useRef<HTMLButtonElement>(null);
	const searchNav = useRef<readonly string[]>([]);
	const searchActiveRef = useRef(0);
	searchActiveRef.current = searchActive;
	const searching = searchOpen && query.trim() !== "";
	useEffect(() => {
		if (!searchOpen || searchApi) return;
		let live = true;
		void import("./sidebar-search-lazy").then((api) => {
			if (live) setSearchApi(api);
		});
		return () => {
			live = false;
		};
	}, [searchOpen, searchApi]);
	useEffect(() => {
		if (!searchOpen) return;
		searchInput.current?.focus();
		// Something else (the composer's autofocus) may take focus in the same turn.
		const frame = requestAnimationFrame(() => searchInput.current?.focus());
		return () => cancelAnimationFrame(frame);
	}, [searchOpen]);
	useEffect(() => {
		function focusSearch() {
			setSearchOpen(true);
			requestAnimationFrame(() => {
				searchInput.current?.focus();
				searchInput.current?.select();
			});
		}
		window.addEventListener(FOCUS_SIDEBAR_SEARCH_EVENT, focusSearch);
		return () =>
			window.removeEventListener(FOCUS_SIDEBAR_SEARCH_EVENT, focusSearch);
	}, []);
	// Message text from this computer's index (the desktop app); asked again
	// while the app is still indexing, so hits appear as the index fills.
	useEffect(() => {
		if (!searching || !searchApi) {
			setBody((current) => (current === NO_BODY ? current : NO_BODY));
			return;
		}
		let cancelled = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const run = () =>
			void searchApi.fetchBodyHits(query).then((answer) => {
				if (cancelled) return;
				setBody(answer);
				if (answer.indexing) timer = setTimeout(run, 1500);
			});
		run();
		return () => {
			cancelled = true;
			if (timer) clearTimeout(timer);
		};
	}, [searching, searchApi, query]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new query starts at the top.
	useEffect(() => setSearchActive(0), [query]);
	const searchDocs = useMemo(
		() =>
			searchOpen && searchApi ? searchApi.buildSearchDocs(threadRows) : null,
		[searchOpen, searchApi, threadRows],
	);
	const searchMatches = useMemo(
		() =>
			searching && searchApi && searchDocs
				? searchApi.rankSidebarSearch(searchDocs, query, body.hits)
				: null,
		[searching, searchApi, searchDocs, query, body.hits],
	);
	function closeSearch() {
		setSearchOpen(false);
		setQuery("");
		searchToggle.current?.focus();
	}
	function moveSearch(step: 1 | -1) {
		const count = searchNav.current.length;
		setSearchActive((index) => (count ? (index + step + count) % count : 0));
	}
	function openActiveSearchResult() {
		const id = searchNav.current[searchActiveRef.current];
		if (id) document.getElementById(`sidebar-chat-btn-${id}`)?.click();
	}
	// The row the arrows are on stays in view.
	// biome-ignore lint/correctness/useExhaustiveDependencies: scroll when the active row changes.
	useEffect(() => {
		if (!searching) return;
		document
			.querySelector("#project-sidebar [data-search-active='true']")
			?.scrollIntoView({ block: "nearest" });
	}, [searching, searchActive, searchMatches]);
	const yRows = y2Rows({
		// A Super agent its project no longer lists (just archived) leaves at once,
		// not when the chat list is read again.
		y2: y2Chats.filter(({ chat, project }) => {
			const ids = (projects.find((entry) => entry.id === project.id) ?? project)
				.ySquaredIds;
			return !ids || ids.includes(chat.id);
		}),
		threads: allThreads,
		statusOf: chatStatus,
	});
	// A project with Y on always has its Super agent row, from the project
	// itself, not from its chat list: a list that has not arrived (or has no
	// Y² chat yet) must not make the row vanish.
	const yPending = projects.filter(
		(project) =>
			project.yEnabled &&
			// An archived Super agent is not on its way: no row waits for one.
			!project.ySquaredArchived &&
			!yRows.some((row) => row.project.id === project.id),
	);
	// One number for each project, from 1: its Super agents' and its threads'
	// rows carry the same one (`--project-order`), so a person's style can put
	// them together with CSS `order`, for any number of projects (ui-regions.ts).
	const projectNumbers = new Map<string, number>();
	function projectOrder(projectId: string) {
		const order = projectNumbers.get(projectId) ?? projectNumbers.size + 1;
		projectNumbers.set(projectId, order);
		return order;
	}
	for (const { project } of yRows) projectOrder(project.id);
	for (const project of yPending) projectOrder(project.id);
	for (const { project } of listedThreads) projectOrder(project.id);
	/** What every row says of its project, for styles. */
	function projectHooks(project: Pick<Project, "id"> | undefined) {
		if (!project) return {};
		return {
			"data-project-id": project.id,
			style: { "--project-order": projectOrder(project.id) } as CSSProperties,
		};
	}
	// "+" starts a chat in the filtered project, else the open one.
	const newChatProject =
		filterProject ??
		projects.find((project) => project.id === selectedProjectId) ??
		projects[0];
	const selected = projects.find((project) => project.id === selectedProjectId);
	const newChatActive = newChatIsActive({
		projectSelected: Boolean(selected),
		hasUserMessage,
	});

	// Hydration renders the server's times; this client's clock takes over before the paint.
	useLayoutEffect(() => {
		setNowMs(Date.now());
		const timer = window.setInterval(() => setNowMs(Date.now()), 60_000);
		return () => window.clearInterval(timer);
	}, []);

	useLayoutEffect(() => {
		if (hydrated) dropFirstPaintStyles();
	}, [hydrated]);

	useEffect(() => {
		const chat = chats.find((row) => row.id === selectedChatId);
		if (!chat) return;
		const turnStatus = openTurnStatus ?? chat.turnStatus;
		if (isTurnRunning(turnStatus ?? "idle")) return;
		const key = sidebarChatSeenKey({ ...chat, turnStatus });
		setSeenKeys((current) => {
			if (current.includes(key)) return current;
			const next = trimmedSeenChatKeys([...current, key]);
			writeStorage(CHAT_SEEN_STORAGE_KEY, seenChatStorageValue(next));
			return next;
		});
	}, [selectedChatId, openTurnStatus, chats]);

	function persistPinned(next: readonly string[]) {
		setPinnedChatIds(next);
		writeStorage(SIDEBAR_PINNED_CHATS_KEY, pinnedChatStorageValue(next));
	}

	function toggleProjects() {
		onToggle();
		// Focus follows the toggle that stays: the sidebar's own once open,
		// the chat's top-left one once closed.
		// Not when focus is already somewhere else on the page (the composer
		// being typed in as a new chat opens and the overlay sidebar closes by
		// itself): that took focus from the box mid-word.
		requestAnimationFrame(() => {
			const active = document.activeElement;
			const own =
				!active ||
				active === document.body ||
				active.closest(".project-sidebar-frame") !== null ||
				active.classList.contains("workspace-sidebar-toggle");
			if (own) (expanded ? leftToggle : sidebarToggle).current?.focus();
		});
	}

	/** Main's turn, or a helper's (an active turn the list reports). */
	function chatRunning(chat: SidebarChat) {
		return (
			sidebarChatIsRunning({
				chatId: chat.id,
				turnStatus:
					chat.id === selectedChatId ? openTurnStatus : chat.turnStatus,
				busyChatIds,
				openChatId: selectedChatId,
				openTurnStatus,
			}) || Boolean(chat.workingSince)
		);
	}

	/** The open chat's own turn is fresher than the listed one. */
	function chatWaitingOn(chat: SidebarChat) {
		return chat.id === selectedChatId && openTurnStatus === "running"
			? null
			: chat.waitingOn;
	}

	function chatStatus(chat: SidebarChat): SidebarStatusGroup {
		return sidebarStatusGroup({
			running: chatRunning(chat),
			waitingOn: chatWaitingOn(chat),
			waitsForSetup: chat.waitsForSetup,
			starting: chat.starting,
		});
	}

	/** A chat on this computer whose runner is restarting or gone is not drawn as Working. */
	function chatConnection(chat: SidebarChat) {
		return localConnection(
			localState,
			chat.localOnly === true ||
				(Boolean(chat.deviceId) && chat.deviceId === localState?.deviceId),
		);
	}

	function rowStatus(
		chat: SidebarChat,
		seen: { readonly keys: readonly string[]; readonly sinceMs: number | null },
	): SidebarChatStatus {
		const running = chatRunning(chat);
		const selected = chat.id === selectedChatId;
		return sidebarChatStatus({
			running,
			connection: chatConnection(chat),
			waitsForSetup: chat.waitsForSetup,
			starting: chat.starting,
			workingSince: chat.workingSince,
			waitingOn: chatWaitingOn(chat),
			pr: chat.pr,
			unread: sidebarChatUnread({
				selected,
				running,
				turnStatus: selected
					? (openTurnStatus ?? chat.turnStatus)
					: chat.turnStatus,
				updatedAt: chat.updatedAt,
				seen: seen.keys.includes(sidebarChatSeenKey(chat)),
				seenSinceMs: seen.sinceMs,
			}),
		});
	}

	/**
	 * Before hydration: what the rows script needs to mark this row from this
	 * browser's seen chats (src/features/app/first-paint.ts).
	 */
	function firstPaintMarks(chat: SidebarChat) {
		if (hydrated) return {};
		const unseenReply =
			rowStatus(chat, { keys: [], sinceMs: Number.NEGATIVE_INFINITY }).kind ===
			"unread";
		return {
			"data-seen-key": sidebarChatSeenKey(chat),
			"data-updated-at": chat.updatedAt ?? undefined,
			"data-unread-mark": unseenReply ? "true" : undefined,
		};
	}

	/** A top-level section's header row: the title left, its actions right. */
	function sectionHeader(
		id: string,
		title: ReactNode,
		action?: ReactNode,
		className = "sidebar-status-heading sidebar-section-header",
	) {
		return (
			<div className={className}>
				<h3 className="sidebar-section-title" id={`sidebar-section-${id}`}>
					{title}
				</h3>
				{action ? (
					<div className="sidebar-section-actions">{action}</div>
				) : null}
			</div>
		);
	}

	/**
	 * The Y² section: one flat row per Y project (the header is the only "Y²"
	 * text): the mark, the project's name, its last activity and a grey line
	 * summarising its threads.
	 */
	function y2Section(
		rows: readonly Y2Row<Project>[],
		pending: readonly Project[] = [],
	) {
		if (!rows.length && !pending.length) return null;
		return (
			<section
				className="sidebar-y-section sidebar-y2-section"
				data-section="y2"
				aria-labelledby="sidebar-section-y2"
			>
				{sectionHeader("y2", SUPER_AGENT_NAME, addSuperAgentAction(rows))}
				<ul className="sidebar-chats sidebar-y2-list">
					{rows.map((row) => y2Row(row))}
					{pending.map((project) => y2PendingRow(project))}
				</ul>
			</section>
		);
	}

	/**
	 * The section's "+": another Super agent for the open project, or for the
	 * first listed one. Only where the project's Super agents are known (a
	 * cloud project from a server that lists them, or a project of this computer).
	 */
	function addSuperAgentAction(rows: readonly Y2Row<Project>[]) {
		const seen = new Set<string>();
		const choices: { id: string; name: string }[] = [];
		for (const project of [
			...rows.map((row) => row.project),
			...projects.filter((project) => project.yEnabled),
		]) {
			if (!project.superAgents || seen.has(project.id)) continue;
			seen.add(project.id);
			choices.push({ id: project.id, name: projectDisplayName(project) });
		}
		if (!choices.length) return undefined;
		return <AddSuperAgentButton projects={choices} />;
	}

	/** The row's Super agent (its name, role and order), when the project lists them. */
	function superAgentOf(project: Project, chatId: string) {
		return project.superAgents?.find((agent) => agent.id === chatId) ?? null;
	}

	/** A Y project whose chats have not loaded: its place and name, until its Super agent row arrives. */
	function y2PendingRow(project: Project) {
		const name = projectDisplayName(project);
		const hasThreads = allThreads.some((row) => row.project.id === project.id);
		// The cloud's Super agent, else the computer's: a computer's project has
		// only the latter, and the row opened nothing on a click from the
		// project's own thread (it waited for a cloud id that never comes).
		const superAgentId = superAgentChatId(project);
		// A computer's Super agent is listed once it has run; until then it is ready, not loading.
		const unrunOnComputer = !project.ySquaredId && Boolean(superAgentId);
		return (
			<li
				key={`pending-${project.id}`}
				className="sidebar-chat-row sidebar-y2-row"
				data-slot="super-agent-row"
				{...projectHooks(project)}
				data-role="y2"
				data-pending="true"
				aria-busy="true"
			>
				{/* The Super agent's id comes with the project: the row opens it
				    before the chat list has arrived. Without one (Y on, no thread
				    yet) the row opens the project, where its first thread starts. */}
				<button
					type="button"
					className="sidebar-chat"
					title={name}
					aria-current={
						selectedChatId &&
						(project.ySquaredId === selectedChatId ||
							project.ySquaredIds?.includes(selectedChatId))
							? "page"
							: undefined
					}
					onClick={() => {
						const id = superAgentId;
						if (!id) {
							if (project.id !== selectedProjectId) onSelectProject(project.id);
							return;
						}
						if (project.id !== selectedProjectId && onSelectChatInProject)
							onSelectChatInProject(project.id, id);
						else onSelectChat?.(id);
					}}
				>
					<span
						className="sidebar-chat-lead"
						data-control="thread-icon"
						aria-hidden="true"
					>
						<YSquaredMark size={16} />
					</span>
					<span className="sidebar-chat-body">
						<span className="sidebar-chat-title" data-control="thread-title">
							{name}
						</span>
						<span className="sidebar-chat-meta" data-control="thread-meta">
							{unrunOnComputer
								? hasThreads
									? "Ready"
									: "No threads yet"
								: hasThreads
									? "Loading…"
									: project.ySquaredId
										? "No threads yet"
										: "Getting ready"}
						</span>
					</span>
				</button>
				{superAgentId ? (
					<div className="sidebar-chat-trailing">
						<ModThreadRowExtras chatId={superAgentId} title={name} badgesOnly />
					</div>
				) : null}
			</li>
		);
	}

	function y2Row({
		chat,
		project,
		working,
		needsYou,
		summary,
		activityAt,
	}: Y2Row<Project>) {
		const selected = chat.id === selectedChatId;
		const projectName = projectDisplayName(project);
		const agent = superAgentOf(project, chat.id);
		const added = (project.superAgents ?? []).filter(
			(entry) => !isPrimarySuperAgent(entry),
		);
		const addedAt = agent
			? added.findIndex((entry) => entry.id === agent.id)
			: -1;
		// Its name (the project's for an unnamed primary) and, under it, its role.
		const name = agent ? superAgentLabel(agent, projectName) : projectName;
		const shown = rowStatus(chat, {
			keys: shownSeenKeys,
			sinceMs: shownSeenSinceMs,
		});
		const age = compactRelativeAge(activityAt ?? chat.updatedAt, nowMs);
		// Where this Super agent runs: a computer's has a local model there.
		const onComputer = chatRunsOnComputer(chat);
		return (
			<li
				key={chat.id}
				className="sidebar-chat-row sidebar-y2-row"
				data-slot="super-agent-row"
				{...projectHooks(project)}
				data-chat-id={chat.id}
				data-selected={selected}
				data-role="y2"
				data-agent-name={agent?.name ?? undefined}
				data-agent-role={agent?.role ?? undefined}
				data-search-active={
					searchState && searchActiveId === chat.id ? "true" : undefined
				}
				{...firstPaintMarks(chat)}
			>
				<button
					type="button"
					className="sidebar-chat"
					id={searchState ? `sidebar-chat-btn-${chat.id}` : undefined}
					data-selected={selected}
					data-status={shown.kind}
					title={`${name}${onComputer && chat.computerName ? ` on ${chat.computerName}` : ""} · ${summary}`}
					aria-current={selected ? "page" : undefined}
					onPointerEnter={() => {
						onChatIntent?.(chat.id);
						if (project && project.id !== selectedProjectId)
							onProjectIntent?.(project.id);
					}}
					onFocus={() => {
						onChatIntent?.(chat.id);
						if (project && project.id !== selectedProjectId)
							onProjectIntent?.(project.id);
					}}
					onPointerDown={() => onChatIntent?.(chat.id)}
					onClick={() =>
						project.id !== selectedProjectId && onSelectChatInProject
							? onSelectChatInProject(project.id, chat.id)
							: onSelectChat?.(chat.id)
					}
				>
					<span
						className="sidebar-chat-lead"
						data-control="thread-icon"
						aria-hidden="true"
					>
						<YSquaredMark size={16} live={working > 0} />
					</span>
					<span className="sidebar-chat-body">
						<span className="sidebar-chat-title" data-control="thread-title">
							{name}
						</span>
						<span className="sidebar-chat-meta" data-control="thread-meta">
							{/* A computer's Super agent names its computer; the cloud one
							    keeps its summary. Each has the thread rows' place icon. */}
							<span className="sidebar-chat-meta-project">
								<span>
									{agent?.role
										? superAgentMeta(agent, summary)
										: onComputer
											? (chat.computerName ?? summary)
											: summary}
								</span>
							</span>
							{onComputer ? (
								<span
									className="sidebar-chat-meta-icon"
									data-control="thread-badge"
									data-meta="computer"
									title="Runs on a computer"
								>
									<Laptop size={12} strokeWidth={1.5} aria-hidden="true" />
									<span className="sr-only">Runs on a computer</span>
								</span>
							) : (
								<span
									className="sidebar-chat-meta-icon"
									data-control="thread-badge"
									data-meta="machine"
									title="Runs in the cloud"
								>
									<Cloud size={12} strokeWidth={1.5} aria-hidden="true" />
									<span className="sr-only">Runs in the cloud</span>
								</span>
							)}
						</span>
					</span>
				</button>
				<div className="sidebar-chat-trailing" data-control="thread-actions">
					<ModThreadRowExtras chatId={chat.id} title={name} badgesOnly />
					{agent ? (
						<SuperAgentSettingsButton
							agent={agent}
							projectName={projectName}
							canMoveUp={addedAt > 0}
							canMoveDown={addedAt >= 0 && addedAt < added.length - 1}
						/>
					) : null}
					{onArchiveSuperAgent &&
					// An older app keeps its first Super agent, and a browser archives none there.
					!(
						isLocalProjectId(project.id) &&
						!project.archivesFirstSuperAgent &&
						(!agent || isPrimarySuperAgent(agent))
					) ? (
						<button
							type="button"
							className="sidebar-chat-archive"
							aria-label={`Archive ${name}`}
							title="Archive Super agent"
							onClick={(event) => {
								event.stopPropagation();
								onArchiveSuperAgent({
									id: chat.id,
									projectId: project.id,
									label: name,
								});
							}}
						>
							<Archive size={14} strokeWidth={1.5} />
						</button>
					) : null}
					{shown.kind !== "idle" ? (
						<SidebarChatStatusMark
							status={shown}
							label={sidebarChatStatusLabel(shown, nowMs)}
							age={null}
							askingAsDot
						/>
					) : needsYou ? (
						<span
							className="sidebar-chat-needs-you"
							role="img"
							aria-label={y2NeedsYouLabel(needsYou)}
						/>
					) : age ? (
						<span className="sidebar-chat-age">{age}</span>
					) : null}
				</div>
			</li>
		);
	}

	/**
	 * The Threads section: the Y projects' threads as one flat list (Needs
	 * you, Working, the latest finished), the rest folded into "Settled N".
	 * Before hydration the Settled rows that may be pinned render hidden, so
	 * the rows script can show a saved pin that sits past the fold.
	 */
	function threadBlocks(
		rows: readonly { chat: SidebarChat; project: Project }[],
		{
			listId,
			settledShown,
			onToggleSettled,
			empty,
		}: {
			listId: string;
			settledShown: boolean;
			onToggleSettled: () => void;
			empty: string;
		},
	) {
		if (view.groupBy === "project") return projectBlocks(rows, empty);
		// Which threads settle follows their activity; the thread sort only
		// orders what is listed.
		const sections = threadSections(rows, chatStatus, selectedChatId);
		const bySort = <R extends { readonly chat: SidebarChat }>(list: R[]) =>
			view.threadSort === "activity"
				? list
				: sortThreadRows(list, view.threadSort, shownPinnedIds);
		const list = bySort([...sections.list]);
		const settled = bySort([...sections.settled]);
		const settledOpen = settledShown || !hydrated;
		return (
			<>
				{THREAD_GROUPS.map(({ status, label }) => {
					const inGroup = list.filter((row) => chatStatus(row.chat) === status);
					if (!inGroup.length) return null;
					return (
						<div
							key={status}
							className="sidebar-thread-group"
							data-group-name={status}
						>
							<h4 className="sidebar-thread-group-title">
								{label}
								<span className="sidebar-status-count">{inGroup.length}</span>
							</h4>
							<ul className="sidebar-chats sidebar-threads">
								{inGroup.map(({ chat, project }) =>
									chatRow(chat, { project, thread: true }),
								)}
							</ul>
						</div>
					);
				})}
				{!list.length && !settled.length ? (
					<p className="sidebar-empty">{empty}</p>
				) : null}
				{settled.length ? (
					<div className="sidebar-settled" data-open={settledOpen}>
						<button
							type="button"
							className="sidebar-settled-toggle"
							data-control="settled-toggle"
							aria-expanded={settledOpen}
							aria-controls={listId}
							onClick={onToggleSettled}
						>
							<ChevronRight
								className="sidebar-settled-chevron"
								size={14}
								strokeWidth={1.5}
								aria-hidden="true"
							/>
							<span>Settled</span>
							<span className="sidebar-status-count">{settled.length}</span>
						</button>
						{settledOpen ? (
							<ul
								id={listId}
								className="sidebar-chats sidebar-threads sidebar-settled-list"
								aria-label="Settled threads"
							>
								{(hydrated
									? settled
									: settled.filter(({ chat }) =>
											mayBePinned(savedPins, chat.id),
										)
								).map(({ chat, project }) =>
									chatRow(chat, {
										project,
										thread: true,
										pastFold: !hydrated,
									}),
								)}
							</ul>
						) : null}
					</div>
				) : null}
			</>
		);
	}

	/** Group by project: a heading per project, its threads under it. */
	function projectBlocks(
		rows: readonly { chat: SidebarChat; project: Project }[],
		empty: string,
	) {
		const groups = projectThreadGroups(rows, {
			view,
			statusOf: chatStatus,
			pinnedIds: shownPinnedIds,
			selectedChatId,
		});
		if (!groups.length) return <p className="sidebar-empty">{empty}</p>;
		return groups.map(({ project, shown, more }) => {
			const open = expandedProjectIds.includes(project.id);
			const listId = `sidebar-project-${project.id.replace(/[^\w-]/g, "_")}`;
			return (
				<div
					key={project.id}
					className="sidebar-thread-group"
					data-group-name="project"
					data-project-id={project.id}
				>
					<h4 className="sidebar-thread-group-title">
						<span
							className="sidebar-project-dot"
							style={{ background: projectColor(project.id) }}
							aria-hidden="true"
						/>
						<span className="sidebar-thread-group-name">
							{projectDisplayName(project)}
						</span>
						<span className="sidebar-status-count">
							{shown.length + more.length}
						</span>
					</h4>
					<ul id={listId} className="sidebar-chats sidebar-threads">
						{(open ? [...shown, ...more] : shown).map((row) =>
							chatRow(row.chat, { project: row.project, thread: true }),
						)}
					</ul>
					{more.length ? (
						<button
							type="button"
							className="sidebar-settled-toggle"
							data-control="settled-toggle"
							aria-expanded={open}
							aria-controls={listId}
							onClick={() =>
								setExpandedProjectIds((ids) =>
									ids.includes(project.id)
										? ids.filter((id) => id !== project.id)
										: [...ids, project.id],
								)
							}
						>
							{open ? "Show less" : `Show ${more.length} more`}
						</button>
					) : null}
				</div>
			);
		});
	}

	/** The open search's rows: ranked matches, then Settled ones under their own heading. */
	function searchResults(state: NonNullable<typeof searchState>) {
		const rowOf = (hit: (typeof state.live)[number]) =>
			chatRow(hit.chat, {
				project: hit.project,
				thread: true,
				search: {
					api: state.api,
					words: state.words,
					match: hit.match,
					active: hit.chat.id === searchActiveId,
				},
			});
		return (
			<>
				{state.live.length ? (
					<ul className="sidebar-chats sidebar-threads sidebar-search-list">
						{state.live.map(rowOf)}
					</ul>
				) : null}
				{state.settled.length ? (
					<div className="sidebar-thread-group" data-group-name="settled">
						<h4 className="sidebar-thread-group-title">
							Settled
							<span className="sidebar-status-count">
								{state.settled.length}
							</span>
						</h4>
						<ul className="sidebar-chats sidebar-threads sidebar-search-list">
							{state.settled.map(rowOf)}
						</ul>
					</div>
				) : null}
				{!state.nav.length ? (
					<p className="sidebar-empty">No chats match</p>
				) : null}
				{body.indexing ? (
					<p className="sidebar-empty sidebar-search-note">Indexing chats</p>
				) : null}
			</>
		);
	}

	function threadsSection() {
		if (!projects.length && !localRows.length) return null;
		const name = newChatProject ? projectDisplayName(newChatProject) : "";
		return (
			<section
				className="sidebar-y-section sidebar-threads-section"
				data-slot="thread-list"
				data-section="threads"
				aria-labelledby="sidebar-section-threads"
			>
				{sectionHeader(
					"threads",
					"Threads",
					<>
						<button
							ref={searchToggle}
							type="button"
							className="sidebar-search-toggle"
							aria-label="Search chats"
							aria-expanded={searchOpen}
							title={titleWithShortcut("Search chats", searchHint)}
							data-active={searchOpen ? "true" : undefined}
							onClick={() => (searchOpen ? closeSearch() : setSearchOpen(true))}
						>
							<Search size={14} strokeWidth={1.5} />
						</button>
						<SidebarViewMenu view={view} onChange={chooseView} />
						{filterNames.length > 1 ? (
							<MenuSelect
								className="sidebar-thread-filter"
								aria-label="Show threads of"
								align="end"
								value={filterName ?? ""}
								onValueChange={(next) => setFilterName(next || null)}
								options={[
									{ value: "", label: "All projects" },
									...filterNames.map((name) => ({ value: name, label: name })),
								]}
							/>
						) : null}
						{filterProject && onDeleteProject ? (
							<button
								type="button"
								className="sidebar-section-action sidebar-section-archive"
								aria-label={`Archive ${name}`}
								title="Archive project"
								onClick={() => {
									setFilterName(null);
									onDeleteProject(filterProject.id);
								}}
							>
								<Archive size={14} strokeWidth={1.5} />
							</button>
						) : null}
						{newChatProject ? (
							<button
								type="button"
								className="sidebar-section-add"
								aria-label={`New chat in ${name}`}
								title={titleWithShortcut("New chat", newChatHint)}
								data-active={
									newChatProject.id === selectedProjectId && newChatActive
										? "true"
										: undefined
								}
								onClick={() => onNewChat(newChatProject.id)}
							>
								<Plus size={14} strokeWidth={1.5} />
							</button>
						) : null}
					</>,
				)}
				{/* A saved arrangement other than the default holds these rows
				    hidden (their space kept) until React draws it (first-paint.ts). */}
				{searchOpen ? (
					<SidebarSearchField
						inputRef={searchInput}
						onQuery={setQuery}
						onMove={moveSearch}
						onOpenActive={openActiveSearchResult}
						onClose={closeSearch}
						activeDescendant={
							searchActiveId ? `sidebar-chat-btn-${searchActiveId}` : undefined
						}
						resultsId={SEARCH_RESULTS_ID}
						status={
							searchState && searchApi
								? searchApi.searchStatusLine(
										searchState.nav.length,
										body.indexing,
									)
								: ""
						}
					/>
				) : null}
				<div
					className="sidebar-thread-body"
					id={SEARCH_RESULTS_ID}
					data-searching={searchState ? "true" : undefined}
				>
					{searchState ? (
						searchResults(searchState)
					) : (
						<ModPart partKey="thread-list" input={modThreads}>
							{threadBlocks(threadRows, {
								listId: "sidebar-settled-list",
								settledShown: settledExpanded,
								onToggleSettled: () => setSettledExpanded((value) => !value),
								empty: "No threads yet.",
							})}
						</ModPart>
					)}
				</div>
			</section>
		);
	}

	function chatRow(
		listed: SidebarChat,
		{
			project,
			pastFold = false,
			thread = false,
			search,
		}: {
			/** In Recent and Threads: the project the chat belongs to. */
			project?: Project;
			/** Before hydration: past the Settled fold, hidden unless a saved pin. */
			pastFold?: boolean;
			/** A Threads row: flat, a second line of metadata, a waiting thread shows a dot. */
			thread?: boolean;
			/** In the open search: the words to mark and why the row matched. */
			search?: RowSearch;
		} = {},
	) {
		// The open composer's model, and a not yet sent chat's place, come first.
		const chat = withShownModel(listed, shownModels.get(listed.id));
		const modelLogo = chat.listedModelId
			? chatModelLogoProvider(chat.listedModelId)
			: null;
		// A chat only this computer holds has no server copy (nothing to warm up) and hangs under a folder, not a project.
		const localOnly = chat.localOnly === true;
		const note = historyNote(chat.history);
		const status = chatStatus(chat);
		const shown = rowStatus(chat, {
			keys: shownSeenKeys,
			sinceMs: shownSeenSinceMs,
		});
		const label = sidebarChatStatusLabel(shown, nowMs);
		const age = compactRelativeAge(chat.updatedAt, nowMs);
		const pinned = shownPinnedIds.includes(chat.id);
		const canRename = Boolean(onRenameChat && renameableChatIds?.has(chat.id));
		const renaming = canRename && rename.state?.id === chat.id;
		const projectName = project ? projectDisplayName(project) : null;
		const hooks = projectHooks(project);
		const prInMeta = thread && shown.kind === "pr" ? shown.pr : null;
		/** The text with the searched words marked (the text itself with no search). */
		const marked = (text: string): ReactNode =>
			search
				? search.api.highlightParts(text, search.words).map((part, index) =>
						part.hit ? (
							// biome-ignore lint/suspicious/noArrayIndexKey: parts of one string, in order.
							<mark key={index} className="sidebar-search-hit">
								{part.text}
							</mark>
						) : (
							part.text
						),
					)
				: text;
		// A second grey line says where a match was found when the row itself does not show it.
		const searchLine =
			search?.match.field === "body"
				? (search.match.snippet ?? null)
				: search?.match.field === "ref"
					? (chat.workingBranch ?? chat.selectedBranch ?? null)
					: null;
		const row = (
			<li
				key={chat.id}
				className="sidebar-chat-row"
				data-slot="thread-row"
				data-project-id={hooks["data-project-id"]}
				data-search-active={search?.active ? "true" : undefined}
				data-chat-id={chat.id}
				data-selected={chat.id === selectedChatId}
				data-pinned={pinned ? "true" : undefined}
				data-role={chat.role}
				data-variant={thread ? "thread" : undefined}
				data-group={thread ? status : undefined}
				data-done-overflow={pastFold ? "true" : undefined}
				// The thread's colour: its Y and its working spinner.
				style={
					thread
						? ({
								"--thread-color": threadColor(chat),
								...hooks.style,
							} as CSSProperties)
						: hooks.style
				}
				{...firstPaintMarks(chat)}
			>
				{renaming ? (
					<input
						className="sidebar-chat-edit"
						aria-label={`Rename ${chat.title}`}
						value={rename.state?.draft ?? ""}
						maxLength={CHAT_TITLE_MAX}
						// Opened by the Rename choice, never on load.
						// biome-ignore lint/a11y/noAutofocus: the person just asked to rename this row.
						autoFocus
						onFocus={(event) => event.currentTarget.select()}
						onChange={(event) => rename.change(event.target.value)}
						onBlur={() => rename.finish("save")}
						onKeyDown={(event) => {
							if (event.key === "Enter") {
								event.preventDefault();
								rename.finish("save");
							} else if (event.key === "Escape") {
								event.preventDefault();
								rename.finish("cancel");
							}
						}}
					/>
				) : (
					<button
						type="button"
						className="sidebar-chat"
						id={search ? `sidebar-chat-btn-${chat.id}` : undefined}
						onDoubleClick={
							canRename ? () => rename.start(chat.id, chat.title) : undefined
						}
						data-selected={chat.id === selectedChatId}
						data-activity={
							status === "needs-you"
								? "needs-you"
								: status === "working"
									? "running"
									: undefined
						}
						data-status={shown.kind}
						// The status tooltip names the row's state; the title only the chat.
						title={
							label
								? undefined
								: [chat.title, projectName].filter(Boolean).join(" · ")
						}
						aria-current={chat.id === selectedChatId ? "page" : undefined}
						onPointerEnter={() => {
							if (localOnly) return;
							onChatIntent?.(chat.id);
							if (project && project.id !== selectedProjectId)
								onProjectIntent?.(project.id);
						}}
						onFocus={() => {
							if (localOnly) return;
							onChatIntent?.(chat.id);
							if (project && project.id !== selectedProjectId)
								onProjectIntent?.(project.id);
						}}
						onPointerDown={() => {
							if (!localOnly) onChatIntent?.(chat.id);
						}}
						onClick={() =>
							project &&
							!isFolderGroup(project) &&
							project.id !== selectedProjectId &&
							onSelectChatInProject
								? onSelectChatInProject(project.id, chat.id)
								: onSelectChat?.(chat.id)
						}
					>
						{thread ? (
							<>
								{/* The thread's Y, in its own colour, as the super agent has its Y. */}
								<span
									className="sidebar-chat-lead"
									data-control="thread-icon"
									aria-hidden="true"
								>
									<ThreadMark size={16} />
								</span>
								<span className="sidebar-chat-body">
									<span
										className="sidebar-chat-title"
										data-control="thread-title"
									>
										{marked(chat.title)}
									</span>
									<span
										className="sidebar-chat-meta"
										data-control="thread-meta"
									>
										{project ? (
											<span className="sidebar-chat-meta-project">
												<span
													className="sidebar-project-dot"
													style={{ background: projectColor(project.id) }}
													aria-hidden="true"
												/>
												{/* A numbered name ("ytimesy-12") already says the project. */}
												{chat.threadNumber == null ? (
													<span>
														{projectName ? marked(projectName) : null}
													</span>
												) : null}
												{localOnly ? null : (
													<span className="thread-id" data-in="sidebar">
														{threadLabel(projectName, chat)}
													</span>
												)}
											</span>
										) : null}
										{note ? (
											<span
												className="sidebar-chat-meta-icon"
												data-control="thread-badge"
												data-meta={note.kind}
												title={note.label}
											>
												{chat.history === "pending" ? (
													<Loader
														size={12}
														strokeWidth={1.5}
														aria-hidden="true"
													/>
												) : (
													<TriangleAlert
														size={12}
														strokeWidth={1.5}
														aria-hidden="true"
													/>
												)}
												<span className="sr-only">{note.label}</span>
											</span>
										) : null}
										{chat.listedModelId ? (
											<span
												className="sidebar-chat-meta-icon"
												data-control="thread-badge"
												data-meta="model"
												data-provider={modelLogo ?? undefined}
												title={modelDisplayName(chat.listedModelId)}
											>
												{modelLogo ? (
													<ModelProviderLogo provider={modelLogo} size={12} />
												) : (
													<Cpu size={12} strokeWidth={1.5} aria-hidden="true" />
												)}
												<span className="sr-only">
													{modelDisplayName(chat.listedModelId)}
												</span>
											</span>
										) : null}
										{chatRunsOnComputer(chat) ? (
											// A chat on a computer: its work is there, not in a cloud workspace.
											<span
												className="sidebar-chat-meta-icon"
												data-control="thread-badge"
												data-meta="computer"
												title={computerTitle(chat)}
											>
												<Laptop
													size={12}
													strokeWidth={1.5}
													aria-hidden="true"
												/>
												<span className="sr-only">{computerTitle(chat)}</span>
											</span>
										) : chat.workspaceId ? (
											<span
												className="sidebar-chat-meta-icon"
												data-control="thread-badge"
												data-meta="machine"
												title="Has a cloud workspace"
											>
												<Cloud size={12} strokeWidth={1.5} aria-hidden="true" />
												<span className="sr-only">Cloud workspace</span>
											</span>
										) : null}
									</span>
									{searchLine ? (
										<span className="sidebar-chat-snippet">
											{marked(searchLine)}
										</span>
									) : null}
								</span>
							</>
						) : (
							<>
								{/* The icon column every sidebar row shares: in Recent, the
							    chat's project; under a project, empty so titles line up
							    with the project's name. */}
								<span
									className="sidebar-chat-lead"
									data-control="thread-icon"
									aria-hidden="true"
								>
									{project ? (
										<span
											className="sidebar-project-dot"
											style={{ background: projectColor(project.id) }}
										/>
									) : null}
								</span>
								<span
									className="sidebar-chat-title"
									data-control="thread-title"
								>
									{chat.title}
								</span>
								{projectName ? (
									<span className="sr-only">{projectName}</span>
								) : null}
							</>
						)}
						{shown.kind === "working" ? (
							<span className="sr-only">Working</span>
						) : null}
					</button>
				)}
				<div className="sidebar-chat-trailing" data-control="thread-actions">
					{canRename && !renaming ? (
						<button
							type="button"
							className="sidebar-chat-archive sidebar-chat-rename"
							aria-label={`Rename ${chat.title}`}
							title="Rename chat"
							onClick={(event) => {
								event.stopPropagation();
								rename.start(chat.id, chat.title);
							}}
						>
							<Pencil size={14} strokeWidth={1.5} />
						</button>
					) : null}
					<button
						type="button"
						className="sidebar-chat-pin"
						aria-label={pinned ? `Unpin ${chat.title}` : `Pin ${chat.title}`}
						aria-pressed={pinned}
						title={pinned ? "Unpin chat" : "Pin chat"}
						data-pinned={pinned ? "true" : undefined}
						onClick={(event) => {
							event.stopPropagation();
							persistPinned(togglePinnedChatIds(pinnedChatIds, chat.id));
						}}
					>
						<Pin
							size={14}
							strokeWidth={1.5}
							fill={pinned ? "currentColor" : "none"}
						/>
					</button>
					{localOnly ? (
						onArchiveLocal ? (
							<button
								type="button"
								className="sidebar-chat-archive"
								aria-label={`Archive ${chat.title}`}
								title="Archive chat"
								onClick={(event) => {
									event.stopPropagation();
									onArchiveLocal(chat.id);
								}}
							>
								<Archive size={14} strokeWidth={1.5} />
							</button>
						) : null
					) : onDeleteChat && (canArchiveChat?.(chat.id) ?? true) ? (
						<button
							type="button"
							className="sidebar-chat-archive"
							aria-label={`Archive ${chat.title}`}
							title="Archive chat"
							onClick={(event) => {
								event.stopPropagation();
								onDeleteChat(chat.id);
							}}
						>
							<Archive size={14} strokeWidth={1.5} />
						</button>
					) : null}
					<ModThreadRowExtras chatId={chat.id} title={chat.title} />
					<SidebarChatStatusMark
						status={shown}
						label={label}
						age={age}
						onOpenPullRequest={
							onOpenChatPullRequest
								? () => onOpenChatPullRequest(project?.id, chat.id)
								: undefined
						}
						askingAsDot={thread}
						prInMeta={thread}
					/>
				</div>
				{prInMeta ? (
					<div className="sidebar-chat-meta-end">
						<SidebarChatPr
							pr={prInMeta}
							label={label}
							hashed
							onOpen={
								onOpenChatPullRequest
									? () => onOpenChatPullRequest(project?.id, chat.id)
									: undefined
							}
						/>
					</div>
				) : null}
			</li>
		);
		// Mounted only while its card or tooltip is open, so only that one ticks.
		const liveLabel =
			shown.kind === "working" ? <LiveStatusLabel status={shown} /> : label;
		if (thread && project) {
			return (
				<ThreadHoverCard
					key={chat.id}
					data={threadCardData({
						chat,
						project,
						projectName,
						status: liveLabel,
						projectColor: projectColor(project.id),
					})}
					onOpenPullRequest={
						onOpenChatPullRequest
							? () => onOpenChatPullRequest(project.id, chat.id)
							: undefined
					}
				>
					{row}
				</ThreadHoverCard>
			);
		}
		if (!label) return row;
		return (
			<TooltipPrimitive.Root key={chat.id}>
				<TooltipPrimitive.Trigger asChild>{row}</TooltipPrimitive.Trigger>
				<TooltipPrimitive.Portal>
					<TooltipPrimitive.Content
						className="sidebar-status-tooltip"
						side="right"
						sideOffset={10}
					>
						{liveLabel}
					</TooltipPrimitive.Content>
				</TooltipPrimitive.Portal>
			</TooltipPrimitive.Root>
		);
	}

	// What the open search shows: Super agent rows that match, then the ranked
	// threads (Settled ones apart). With no query everything is shown as is.
	const searchState = (() => {
		if (!searching || !searchApi || !searchMatches) return null;
		const api = searchApi;
		const words = api.queryWords(query);
		const settledIds = new Set(
			threadSections(threadRows, chatStatus, selectedChatId).settled.map(
				(row) => row.chat.id,
			),
		);
		const byId = new Map(threadRows.map((row) => [row.chat.id, row]));
		const hits = searchMatches.flatMap((match) => {
			const row = byId.get(match.id);
			return row ? [{ ...row, match }] : [];
		});
		const matchesY = (project: Project, title = "") =>
			api.matchesWords(
				`${projectDisplayName(project)} ${SUPER_AGENT_NAME} ${title}`,
				query,
			);
		const y = yRows.filter((row) => matchesY(row.project, row.chat.title));
		const pending = yPending.filter((project) => matchesY(project));
		const live = hits.filter((hit) => !settledIds.has(hit.chat.id));
		const settled = hits.filter((hit) => settledIds.has(hit.chat.id));
		const nav = [
			...y.map((row) => row.chat.id),
			...live.map((hit) => hit.chat.id),
			...settled.map((hit) => hit.chat.id),
		];
		return { api, words, y, pending, live, settled, nav };
	})();
	searchNav.current = searchState?.nav ?? [];
	const searchActiveId = searchState?.nav[searchActive];

	return (
		// Status tooltips hold no controls: they close as the pointer leaves the row.
		<TooltipPrimitive.Provider delayDuration={300} disableHoverableContent>
			{/* Top left of the chat while the sidebar is closed (as the right
			    sidebar's toggle is top right); open, the
			    sidebar's header has its own toggle (CSS picks, from <html data-sidebar>). */}
			<button
				ref={leftToggle}
				type="button"
				className="workspace-sidebar-toggle left-sidebar-toggle"
				aria-label={expanded ? "Close left sidebar" : "Open left sidebar"}
				title={titleWithShortcut(
					expanded ? "Close left sidebar" : "Open left sidebar",
					sidebarHint,
				)}
				aria-expanded={expanded}
				aria-controls="project-sidebar"
				onClick={toggleProjects}
			>
				<PanelLeft size={16} strokeWidth={1.5} />
			</button>
			<div className="project-sidebar-frame">
				<button
					type="button"
					className="sidebar-backdrop"
					aria-label="Close chats"
					tabIndex={-1}
					onClick={toggleProjects}
				/>
				<aside
					id="project-sidebar"
					data-slot="sidebar"
					className="project-sidebar"
					aria-label="Projects and chats"
					inert={!expanded}
					aria-hidden={!expanded}
					onKeyDown={(event) => {
						if (event.key === "Escape" && expanded) {
							event.preventDefault();
							toggleProjects();
						}
					}}
				>
					<div className="sidebar-brand-row">
						<BrandLink>
							<Wordmark />
						</BrandLink>
						<button
							ref={sidebarToggle}
							type="button"
							className="workspace-sidebar-toggle sidebar-brand-toggle"
							aria-label="Close left sidebar"
							title={titleWithShortcut("Close left sidebar", sidebarHint)}
							aria-expanded={expanded}
							aria-controls="project-sidebar"
							onClick={toggleProjects}
						>
							<PanelLeft size={16} strokeWidth={1.5} />
						</button>
					</div>
					<div className="sidebar-toolbar">
						<button
							type="button"
							className="sidebar-new-project"
							onClick={onAddProject}
						>
							<Plus size={16} strokeWidth={1.5} />
							New project
						</button>
					</div>
					{onOpenMemory ? (
						<nav className="sidebar-nav" aria-label="Workspace">
							{onOpenWorkItems
								? (
										[
											["issues", "Issues", CircleDot],
											["pull-requests", "Pull requests", GitPullRequest],
										] as const
									).map(([kind, label, Icon]) => {
										const waiting =
											kind === "issues"
												? (waitingOnYou?.issues ?? 0)
												: (waitingOnYou?.pullRequests ?? 0);
										return (
											<button
												key={kind}
												type="button"
												className="sidebar-nav-item"
												aria-current={
													workItemsActive === kind ? "page" : undefined
												}
												onPointerEnter={onWorkItemsIntent}
												onFocus={onWorkItemsIntent}
												onClick={() => onOpenWorkItems(kind)}
											>
												<Icon size={16} strokeWidth={1.5} />
												{label}
												{waiting ? (
													<span
														className="sidebar-nav-badge"
														role="img"
														aria-label={`${waiting} waiting on you`}
														title="Waiting on you"
													>
														{waiting > 99 ? "99+" : waiting}
													</span>
												) : null}
											</button>
										);
									})
								: null}
							<button
								type="button"
								className="sidebar-nav-item"
								aria-current={memoryActive ? "page" : undefined}
								onPointerEnter={onMemoryIntent}
								onFocus={onMemoryIntent}
								onClick={onOpenMemory}
							>
								<BookMarked size={16} strokeWidth={1.5} />
								Memory
							</button>
							<ModPageNavItems />
						</nav>
					) : null}
					{/* With chats from coding-agent sessions the Super agent and Threads
					    share ONE scroll area (a long list used to push the Super agent to
					    height 0 and nothing scrolled); otherwise this wrapper adds no box. */}
					<div
						className={
							localRows.length || computersLive
								? "sidebar-scroll"
								: "sidebar-scroll-off"
						}
					>
						{projects.length || localRows.length ? (
							<div className="sidebar-y-sections" data-slot="sidebar-lists">
								{/* Chats brought in before the first project have no Super agent yet. */}
								{projects.length === 0
									? null
									: searchState
										? y2Section(searchState.y, searchState.pending)
										: y2Section(yRows, yPending)}
								<ModSidebarSections />
								{threadsSection()}
							</div>
						) : null}
						{computersLive ? (
							<Suspense fallback={null}>
								<ComputersSection
									selectedChatId={selectedChatId}
									onOpen={(chatId) => onSelectChat?.(chatId)}
								/>
							</Suspense>
						) : null}
					</div>
					{projects.length || localRows.length || projectsLoading ? null : (
						<p className="sidebar-empty">No projects yet.</p>
					)}
					<SessionsFoundCard />
					{onOpenSettings ? (
						<SidebarAccountButton onOpen={onOpenSettings} initial={account} />
					) : null}
				</aside>
				{hydrated ? null : (
					// Runs as the server's HTML parses, before the rail below paints.
					<script
						// biome-ignore lint/security/noDangerouslySetInnerHtml: our own constant script, no user input.
						dangerouslySetInnerHTML={{ __html: FIRST_PAINT_ROWS_SCRIPT }}
						suppressHydrationWarning
					/>
				)}
			</div>
		</TooltipPrimitive.Provider>
	);
}

function SidebarAccountButton({
	onOpen,
	initial,
}: {
	onOpen: () => void;
	initial?: SidebarAccount;
}) {
	const account = useQuery({
		queryKey: ["account"],
		queryFn: () =>
			requestJson<{
				user: {
					name?: string | null;
					email?: string | null;
					image?: string | null;
				};
			}>("/api/account"),
	});
	const user = account.data?.user ?? initial ?? {};
	const name = accountDisplayName(user);
	const settingsHint = useShortcutHint("openSettings");
	return (
		<button
			type="button"
			className="sidebar-account"
			aria-label={`Settings for ${name}`}
			title={titleWithShortcut("Settings", settingsHint)}
			onClick={onOpen}
		>
			{user.image ? (
				<img src={user.image} width={28} height={28} alt="" />
			) : (
				<span className="sidebar-account-initials" aria-hidden="true">
					{accountInitials(user)}
				</span>
			)}
			<span className="sidebar-account-copy">
				<span className="sidebar-account-name">{name}</span>
				<span className="sidebar-account-meta">Settings</span>
			</span>
		</button>
	);
}

/**
 * The row's one status on the right: an icon, an unread dot, or the relative
 * time. A working chat shows the spinner instead of a time; its tooltip
 * carries the one clock, the time it has been working.
 */
function SidebarChatStatusMark({
	status,
	label,
	age,
	onOpenPullRequest,
	askingAsDot = false,
	prInMeta = false,
}: {
	status: SidebarChatStatus;
	label: string | null;
	age: string | null;
	onOpenPullRequest?: () => void;
	/** Under Y²: waiting on the user reads as the badge's colour, a dot. */
	askingAsDot?: boolean;
	/** A Threads row shows its pull request on the second line: the time stays here. */
	prInMeta?: boolean;
}) {
	const time = age ? <span className="sidebar-chat-age">{age}</span> : null;
	switch (status.kind) {
		case "asking":
			if (askingAsDot)
				return (
					<span
						className="sidebar-chat-needs-you"
						role="img"
						aria-label={label ?? undefined}
					/>
				);
			return (
				<span
					className="sidebar-chat-status"
					data-status="asking"
					role="img"
					aria-label={label ?? undefined}
				>
					<MessageCircleQuestion size={14} strokeWidth={2} aria-hidden="true" />
				</span>
			);
		case "connection":
			return (
				<span
					className="sidebar-chat-status"
					data-status={status.state}
					role="img"
					aria-label={label ?? undefined}
				>
					<WifiOff size={14} strokeWidth={2} aria-hidden="true" />
				</span>
			);
		case "setup":
			return (
				<span
					className="sidebar-chat-status"
					data-status="setup"
					role="img"
					aria-label={label ?? undefined}
				>
					<Clock3 size={14} strokeWidth={2} aria-hidden="true" />
				</span>
			);
		case "failed":
			return (
				<span
					className="sidebar-chat-status"
					data-status="failed"
					role="img"
					aria-label={label ?? undefined}
				>
					<TriangleAlert size={14} strokeWidth={2} aria-hidden="true" />
				</span>
			);
		case "pr":
			if (prInMeta) return time;
			return (
				<SidebarChatPr
					pr={status.pr}
					label={label}
					onOpen={onOpenPullRequest}
				/>
			);
		case "unread":
			return (
				<span
					className="sidebar-chat-unread"
					role="img"
					aria-label={label ?? undefined}
				/>
			);
		case "working":
			return (
				<span className="sidebar-chat-status" data-status="working">
					<MatrixDotLoader className="sidebar-chat-working" />
				</span>
			);
		case "idle":
			return time;
	}
}

function SidebarChatPr({
	pr,
	label,
	onOpen,
	hashed = false,
}: {
	pr: SidebarPullRequest;
	label: string | null;
	onOpen?: () => void;
	/** Shown as "#105" (a Threads row's badge) rather than "105". */
	hashed?: boolean;
}) {
	const Icon = {
		open: GitPullRequest,
		draft: GitPullRequestDraft,
		merged: GitMerge,
		closed: GitPullRequestClosed,
	}[pr.state];
	return (
		<a
			className="sidebar-chat-status sidebar-chat-pr"
			data-pr={pr.state}
			href={pr.url}
			target="_blank"
			rel="noreferrer"
			aria-label={label ?? undefined}
			onClick={(event) => {
				event.stopPropagation();
				// A plain click opens ytimesy's own review; a modified click
				// (new tab, new window) still goes to GitHub.
				if (
					!onOpen ||
					event.metaKey ||
					event.ctrlKey ||
					event.shiftKey ||
					event.button !== 0
				)
					return;
				event.preventDefault();
				onOpen();
			}}
		>
			<Icon size={14} strokeWidth={2} aria-hidden="true" />
			<span aria-hidden="true">{hashed ? `#${pr.number}` : pr.number}</span>
			{pr.checks === "passed" ? (
				<Check
					className="sidebar-chat-check"
					data-checks="passed"
					size={11}
					strokeWidth={2.6}
					aria-hidden="true"
				/>
			) : pr.checks === "failed" ? (
				<X
					className="sidebar-chat-check"
					data-checks="failed"
					size={11}
					strokeWidth={2.6}
					aria-hidden="true"
				/>
			) : null}
		</a>
	);
}

/** "Working · 1m 12s", ticking each second while the card or tooltip is open. */
function LiveStatusLabel({ status }: { status: SidebarChatStatus }) {
	const [nowMs, setNowMs] = useState(() => Date.now());
	useEffect(() => {
		const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
		return () => window.clearInterval(timer);
	}, []);
	return <>{sidebarChatStatusLabel(status, nowMs)}</>;
}

/** localStorage can be missing or throw (private mode, blocked site data). */
function readStorage(key: string): string | null {
	if (typeof window === "undefined") return null;
	try {
		return window.localStorage.getItem(key);
	} catch {
		return null;
	}
}

function writeStorage(key: string, value: string) {
	try {
		window.localStorage.setItem(key, value);
	} catch {
		// The marker only lives for this page then.
	}
}
