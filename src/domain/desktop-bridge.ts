import type { MemoryLoad } from "./low-memory";
import type { SuperAgentAnswer, SuperAgentChange } from "./super-agents";
/**
 * What the ytimesy desktop app (packages/desktop) adds to the web app:
 * `window.ytimesyDesktop`, exposed by its preload script on the app's own
 * origin only. The web app stays the same page in a browser and on the
 * desktop; where this bridge exists, it can also read the coding-agent
 * sessions on the user's computer and continue one in the cloud.
 *
 * The desktop app and the page can be different versions (the page is served
 * by ytimesy, the app is installed), so the page checks `version` and every
 * field added later is optional.
 */

import type {
	AdoptImportAnswer,
	AgentSessionsAnswer,
	AgentSessionsRequest,
	PrepareImportAnswer,
} from "./agent-sessions-view";
import type { DesktopEventName } from "./analytics";
import type {
	CliId,
	CliToolsState,
	CliUpdateProgress,
	CliUpdateResult,
} from "./cli-tools";
import type { DesktopSignInProvider } from "./desktop-sign-in";
import type { AppUpdateView } from "./desktop-update";
import type { AllowChatFolderResult } from "./first-send-folder";
import type {
	LocalChatDetail,
	LocalChatList,
	LocalChatPage,
	LocalChatSearch,
	LocalChatSince,
	LocalProjectEntry,
	LocalProjectList,
	LocalUsageRow,
	LocalViewNote,
} from "./local-chat-reads";
import type {
	ComputerAuditEntry,
	ComputerBanner,
	ComputerUseStatus,
} from "./local-computer";
import type { LocalAgent } from "./local-import-view";
import type { LocalPlanModel, LocalProvider } from "./local-route";
import type { SessionImportStatus } from "./session-import-view";
import type { SessionSyncStatus } from "./session-sync-view";

export const DESKTOP_BRIDGE_VERSION = 1;

/** The name the desktop app adds to its user agent (`ytimesy-desktop/<version>`). */
export const DESKTOP_USER_AGENT_PRODUCT = "ytimesy-desktop";

/** Whether a request comes from the desktop app (known on the server, so the first paint needs no client state). */
export function isDesktopUserAgent(userAgent: string | null | undefined) {
	return (userAgent ?? "").includes(`${DESKTOP_USER_AGENT_PRODUCT}/`);
}

/** One coding-agent session on this computer, as the desktop's list shows it. */
export type LocalSessionSummary = {
	/** The reader's tool id (`cursor-agent` and `cursor` are both Cursor). */
	readonly tool: string;
	readonly agent: LocalAgent;
	readonly id: string;
	readonly title: string | null;
	/** The folder the work is in: its Git work tree root, or the folder itself. */
	readonly folder: string;
	/** The folder as shown (`~/code/app`). */
	readonly display: string;
	/** `owner/name` on GitHub, when the folder has a GitHub remote. */
	readonly repository: string | null;
	readonly branch: string | null;
	/** Milliseconds since the epoch. */
	readonly updatedAt: number;
	readonly messages: number;
	readonly bytes: number;
};

export type LocalSessionList = {
	readonly sessions: readonly LocalSessionSummary[];
	/** Sessions left out because their agent does not record a folder. */
	readonly withoutFolder: number;
};

/** What continuing a session would do, for the user to confirm. */
export type HandoffPlanView = {
	readonly session: {
		readonly agentName: string;
		readonly title: string | null;
		readonly folder: string;
		readonly messages: number;
	};
	/** How the folder reaches ytimesy. */
	readonly target:
		| {
				readonly kind: "project";
				readonly repository: string;
				readonly projectName: string;
				/** No project holds the repository yet; continuing makes one. */
				readonly newProject: boolean;
		  }
		| {
				/** The ytimesy GitHub app cannot see the repository yet. */
				readonly kind: "grant-access";
				readonly repository: string;
				readonly connectUrl: string;
		  }
		| {
				/** No GitHub repository: a new private one, made with the user's `gh`. */
				readonly kind: "no-repository";
				readonly reason: "no-git" | "no-remote" | "other-host";
				readonly canCreateRepository: boolean;
				readonly suggestedName: string;
		  };
	readonly branch: {
		readonly name: string;
		/** The branch or commit it starts from; null for a folder without Git. */
		readonly from: string | null;
		readonly visibility: "public" | "private" | "unknown" | "new";
		readonly trackedChanged: readonly string[];
		/** Untracked files that can be pushed too (the user decides). */
		readonly untracked: readonly string[];
		readonly skipped: number;
		/** Not a Git repository: the whole folder becomes the first commit. */
		readonly wholeFolder: boolean;
	} | null;
	/** Names of .env / .env.local variables (never values). */
	readonly secretNames: readonly string[];
	/** What still blocks the import, in the CLI's words (empty: ready). */
	readonly needs: readonly string[];
};

/** The user's answers to the plan. */
export type HandoffChoices = {
	readonly pushUntracked: boolean;
	/** Also allowed in a public repository (or one of unknown visibility). */
	readonly allowPublic: boolean;
	readonly secretNames: readonly string[];
	/** Create a private GitHub repository with this name (folder without one). */
	readonly createRepository?: string;
};

export type HandoffRequest = {
	/** The one-time import code this page just made (createLocalImportFn). */
	readonly code: string;
	readonly session: { readonly tool: string; readonly id: string };
	readonly choices: HandoffChoices;
};

export type HandoffDone = {
	readonly openUrl: string;
	readonly repository: string | null;
	readonly branch: string;
	readonly pushed: number;
	readonly skipped: number;
	readonly secrets: readonly string[];
};

export type HandoffResult =
	| { readonly step: "plan"; readonly plan: HandoffPlanView }
	| { readonly step: "needs-decision"; readonly needs: readonly string[] }
	| { readonly step: "done"; readonly done: HandoffDone }
	| { readonly step: "cancelled" }
	| { readonly step: "error"; readonly error: string; readonly next: string };

/** What the app says about its own build (packages/desktop/src/version-info.ts). */
export type DesktopAbout = {
	readonly version: string;
	readonly channel: "stable" | "beta";
	/** The short commit the build came from; `dev` from the sources. */
	readonly commit: string;
	/** macOS: signed with a Developer ID (null: not checked). */
	readonly signed: boolean | null;
};

export interface DesktopBridge {
	readonly version: number;
	/** `darwin`, `win32` or `linux`. */
	readonly platform: string;
	readonly appVersion: string;
	/** The app's version, channel and build commit (Settings shows it, copyable); absent in older apps. */
	about?(): Promise<DesktopAbout>;
	listLocalSessions(): Promise<LocalSessionList>;
	/** Uses the code (once) and returns the plan; uploads nothing. */
	planHandoff(request: HandoffRequest): Promise<HandoffResult>;
	/** Pushes the work to a ytimesy branch, uploads the session, opens the chat. */
	runHandoff(request: HandoffRequest): Promise<HandoffResult>;
	cancelHandoff(code: string): Promise<HandoffResult>;
	/** Progress lines while a hand-off runs; returns the unsubscribe. */
	onHandoffProgress(listener: (line: string) => void): () => void;
	/**
	 * What the app itself saw (offline page shown, a crashed page, the local
	 * runner's state), for the page to send to analytics under the user's own
	 * consent: the app has no tracker of its own. Absent in older apps.
	 */
	onAppEvent?(
		/** `errorClass`: why a turn failed, a class name only (newer apps). */
		listener: (name: DesktopEventName, errorClass?: string) => void,
	): () => void;
	/** Starts GitHub or Google sign-in in the user's browser (the welcome screen); absent in older apps. */
	signIn?(provider: DesktopSignInProvider): Promise<void>;
	/** A clicked link that did not reach the browser (refused or not openable); returns the unsubscribe. Absent in older apps. */
	onLinkFailed?(
		listener: (failure: { url: string; reason: "failed" | "blocked" }) => void,
	): () => void;
	/** Hands a link to the browser again (the toast's Open); true when it was handed over. Absent in older apps. */
	openLink?(url: string): Promise<boolean>;
	/** Shows and focuses this page's window (a notification was clicked); absent in older apps. */
	focusWindow?(): void;
	/** macOS: the empty top bar moves the window (no CSS drag region); absent elsewhere and in older apps. */
	startWindowDrag?(): void;
	endWindowDrag?(): void;
	zoomWindow?(): void;
	/** Local chats on this computer (docs/local-execution.md); absent in older apps. */
	readonly local?: LocalChatsBridge;
	/** The built-in browser panel for local chats (docs/local-execution.md); absent in older apps. */
	readonly browser?: BrowserPanelBridge;
	/** Opt-in computer use on a Mac; absent elsewhere and in older apps. */
	readonly computer?: ComputerUseBridge;
	/** The Terminal tab of a chat on this computer: a real shell in its worktree; absent in older apps. */
	readonly terminal?: TerminalPanelBridge;
	/**
	 * The page's own problems for the app's diagnostics (docs/diagnostics.md): a
	 * caught render error, a window error or a blank chat. The app scrubs it,
	 * always keeps it in its local log, and sends it only while the person's
	 * sharing choice is on. Absent in older apps.
	 */
	readonly diagnostics?: {
		report(report: import("./renderer-report").RendererReport): void;
	};
	/**
	 * Reads of the local chat store on this computer (docs/design/local-first-chats.md,
	 * phase 2). Absent unless the app runs with YTIMESY_LOCAL_FIRST, and in older apps.
	 */
	readonly chats?: LocalChatsReadBridge;
	/** The app's own updater (restart to update); absent in older apps. */
	readonly updates?: AppUpdatesBridge;
	/** The person's customizations on this computer (mods-bridge.ts); absent in older apps. */
	readonly mods?: import("./mods-bridge").ModsBridge;
}

/** The desktop app's updater, as the page sees it. */
export interface AppUpdatesBridge {
	state(): Promise<AppUpdateView>;
	onState(listener: (state: AppUpdateView) => void): () => void;
	/** Installs the downloaded version and restarts by itself (not while a local chat runs). */
	install(): void;
	/** Looks for an update now. */
	check(): void;
	/** "Remind me later": the prompt stays quiet for a few hours. */
	later?(): void;
	/** Installs by itself when the last local chat ends. */
	installWhenIdle?(): void;
	/** Takes back installWhenIdle. */
	cancelWait?(): void;
	/** Follows early access ("beta") or not, and checks at once; absent in older apps. */
	setChannel?(channel: "stable" | "beta"): Promise<DesktopAbout>;
}

/** What the page hands the app to send (text only; a send with files goes the server's way). */
export type LocalChatSendInput = {
	readonly chatId: string;
	readonly text: string;
	/** The local route id (`local:<provider>:<model>`). */
	readonly modelId: string;
	readonly variant?: string;
	/** Fast mode, when the composer chose it. */
	readonly speed?: "fast";
	/** The page shows next message suggestions (an older app ignores it). */
	readonly suggest?: true;
	/** The turn id the page chose (uuid): the relay events and the server's turn use it. */
	readonly clientTurnId: string;
	/** The message's id (uuid): its transcript item and the server's idempotency key. */
	readonly messageId?: string;
	/**
	 * The first message of a new chat on this computer (local-first phase 3):
	 * the project and the folder's path. The app opens the chat's metadata row
	 * on the server with an opaque folder id, never the path.
	 */
	readonly newChat?: { readonly projectId: string; readonly folder: string };
	/**
	 * A message of the side chat of this chat, which only this computer holds
	 * (`chatId` is localSideChatId of it). Only for an app whose bridge says `sideChats`.
	 */
	readonly sideOf?: string;
	/** Files attached to the message: they become files on this computer, never sent to the server. */
	readonly attachments?: readonly {
		readonly name: string;
		readonly mediaType: string;
		readonly base64: string;
	}[];
};

export type LocalChatSendAnswer =
	| {
			readonly started: true;
			readonly turnId: string;
			readonly messageId: string;
	  }
	| {
			/**
			 * A turn runs in the chat (or messages wait ahead): the computer keeps
			 * the message, sealed, and starts it in order when the chat is idle.
			 */
			readonly started: false;
			readonly queued: true;
			readonly position: number;
	  }
	| {
			readonly started: false;
			/** `off`: the app has no local store; otherwise why the copy cannot start it. */
			readonly reason: string;
	  };

/**
 * A chat's page and deltas from the encrypted store on this computer, in the
 * shapes of the server's reads. Every answer can be `local: false`: read the
 * server then. Decrypted in the app's runner, passed by structured clone.
 */
export interface LocalChatsReadBridge {
	/** The app runs a side chat beside a chat it alone holds (`send` takes `sideOf`). Absent in an older app. */
	readonly sideChats?: true;
	/**
	 * Whether the app lets the page use the local store now (the app decides from
	 * the server's rollout and the store being open) and whether new chats may
	 * start here. Absent in an older app that exposes `chats` only when it is on.
	 */
	state?(): Promise<{
		readonly active: boolean;
		readonly newChats: boolean;
		/** Local-only mode: this computer's chats and projects have no server record (absent when off). */
		readonly localOnly?: boolean;
	}>;
	onState?(
		listener: (state: {
			readonly active: boolean;
			readonly newChats: boolean;
			readonly localOnly?: boolean;
		}) => void,
	): () => void;
	/** The chats this computer holds (titles, folder and branch as shown, whether the copy is whole). */
	list(): Promise<LocalChatList>;
	/**
	 * The tokens of the chats this computer alone holds (the server has no record
	 * of them), per day and model, for the Usage tab. Absent in an older app.
	 */
	usage?(): Promise<{ readonly rows: readonly LocalUsageRow[] }>;
	/** The page a chat opens on, or (with `beforeId`) the turns before that item. */
	page(input: {
		readonly chatId: string;
		readonly turns?: number;
		readonly beforeId?: string;
	}): Promise<LocalChatPage>;
	/** What changed since the page's token. */
	since(input: {
		readonly chatId: string;
		readonly rev: number;
		readonly count: number;
	}): Promise<LocalChatSince>;
	/** A tool call or canvas whole (the page read cut it), as JSON text. */
	detail(input: {
		readonly chatId: string;
		readonly itemId: string;
	}): Promise<LocalChatDetail>;
	/** An attachment's bytes by its content hash, or null. */
	blob(hash: string): Promise<Uint8Array | null>;
	/** Display fields the page read from the server (view fields, folder, branch), kept beside the local copy. */
	rememberView(note: LocalViewNote): Promise<void>;
	/**
	 * Archives a chat only this computer holds (or brings it back): it stays
	 * on this computer, unlisted, and no import or sync lists it again. False
	 * for any other chat. Absent in an older app.
	 */
	hide?(input: {
		readonly chatId: string;
		readonly hidden: boolean;
	}): Promise<boolean>;
	/**
	 * The person's own title for a chat this computer holds: kept sealed,
	 * never replaced by an import or automatic titling, and shown everywhere
	 * the chat is listed. The saved title, or null (an empty title, a chat not
	 * held here). Absent in an older app.
	 */
	rename?(input: {
		readonly chatId: string;
		readonly title: string;
	}): Promise<string | null>;
	/**
	 * Move to computer (local-only mode): the cloud chat is read with this
	 * computer's identity, written here whole in `folder`, and only then
	 * deleted in the cloud. `cloudCopyKept` when the local copy is written but
	 * the cloud copy could not be deleted yet. Absent in an older app.
	 */
	moveToComputer?(input: {
		readonly chatId: string;
		readonly folder: string;
	}): Promise<
		| {
				readonly ok: true;
				readonly items: number;
				readonly branch: string | null;
				readonly cloudCopyKept?: true;
				readonly message?: string;
		  }
		| { readonly ok: false; readonly message: string }
	>;
	/**
	 * The projects of this computer (local-only mode): folders the app holds as
	 * projects with no server row. Empty when the store is closed. Absent in an
	 * older app.
	 */
	projects?(): Promise<LocalProjectList>;
	/** Makes (or finds) the project of a folder this computer allows; null when the store is closed. */
	addProject?(input: {
		readonly folder: string;
		/** False: a chat's first message makes it, so no Super agent comes with it. */
		readonly y2?: false;
	}): Promise<LocalProjectEntry | null>;
	removeProject?(input: { readonly id: string }): Promise<boolean>;
	/** Gives a project its computer Y² or takes it away. */
	setProjectY2?(input: {
		readonly id: string;
		readonly on: boolean;
	}): Promise<boolean>;
	/**
	 * Adds, renames, re-roles, moves or removes one of a project's Super agents
	 * (src/domain/super-agents.ts); the answer is the project's list after it.
	 * Absent in an older app.
	 */
	superAgent?(change: SuperAgentChange): Promise<SuperAgentAnswer>;
	/**
	 * Text search over the messages of the chats this computer holds (the
	 * sidebar's search field). The query and the hits stay on this computer;
	 * `indexing` is true while some chats are not in the index yet. Absent in an
	 * older app.
	 */
	search?(input: { readonly query: string }): Promise<LocalChatSearch>;
	/**
	 * A send to a chat that runs on this computer: the turn starts HERE at once
	 * (page -> app -> runner) while the same send is registered with the server
	 * in parallel (phase 2). `started: false` says why not: the page then sends
	 * the old way (the server's send, with the same message id). When the server
	 * later refuses the send, `onTurnProgress` delivers an event with `refused`
	 * (code and message) and `settled: "failed"`; the computer has cancelled the
	 * turn and removed the message from its copy. Never sent from a web page.
	 */
	send(input: LocalChatSendInput): Promise<LocalChatSendAnswer>;
	/**
	 * The chat's messages the computer keeps behind a running turn, oldest first,
	 * as queued user messages. With `remove` (a message id), that message is
	 * taken out of the chat's queue first and never starts; the answer is what
	 * still waits. An older app ignores `remove` (the message is still listed).
	 * With `change`, the message is sent now (the running turn reads it at its
	 * next step) or rewritten; only for a message the app marked `changeable`.
	 */
	queued(input: {
		readonly chatId: string;
		readonly remove?: string;
		readonly change?: {
			readonly act: "send" | "edit";
			readonly messageId: string;
			readonly text?: string;
		};
	}): Promise<readonly import("./session-item").UserMessageItem[]>;
	/**
	 * Stop for a chat whose turn runs on this computer alone (local-only chats):
	 * no server holds that turn, so the server's Stop cannot reach it. True when
	 * such a turn was running and has been told to stop; false for any other
	 * chat (the page then stops it the server's way). Absent in an older app.
	 * With a helper's or a Claude Code command's id (`claude-…`), that one is
	 * stopped; `inChat` then names its chat (a browser needs it).
	 */
	stop?(input: {
		readonly chatId: string;
		readonly inChat?: string;
	}): Promise<boolean>;
	/**
	 * The person types in a chat that runs here on Claude Code: it starts now and
	 * waits for the message (nothing is sent, no model is asked). With `end`, the
	 * chat was put away and none waits. `newIn`: the folder of a chat that has
	 * sent nothing yet (an older app starts none for it). Absent in an older app.
	 */
	ready?(input: {
		readonly chatId: string;
		readonly modelId?: string;
		readonly variant?: string;
		readonly newIn?: string;
		readonly end?: true;
	}): Promise<boolean>;
	/**
	 * What a chat this computer holds waits to be woken for (chat-wake.ts).
	 * With `cancel` (a wake's id, or its command's), that one ends first.
	 * Absent in an older app.
	 */
	wakes?(input: {
		readonly chatId: string;
		readonly cancel?: string;
	}): Promise<readonly import("./chat-wake").WakeLineView[]>;
}

/** What the Browser panel shows for a chat's page; pushed by the app. */
export type BrowserPanelEvent =
	| { readonly chatId: string; readonly kind: "want" }
	| {
			readonly chatId: string;
			readonly kind: "state";
			readonly url: string;
			readonly title: string;
			readonly loading: boolean;
			readonly canGoBack: boolean;
			readonly canGoForward: boolean;
			/** A turn of this chat is running and may use the page. */
			readonly agentActive: boolean;
			/** The user took the page over: the agent's calls fail until they hand it back. */
			readonly userControl: boolean;
			/** The running turn's agent opened a page (absent in older apps). */
			readonly agentNavigated?: boolean;
	  };

/**
 * The built-in browser: a page the app draws over the panel's content area
 * (it is not part of the web page). The page loads arbitrary sites in a
 * session of its own and never gets this bridge.
 */
export interface BrowserPanelBridge {
	/** The panel's content area (CSS pixels in the window): show this chat's page there. */
	show(
		chatId: string,
		bounds: { x: number; y: number; width: number; height: number },
	): void;
	/** The panel is hidden (another view or chat): the page stays, unseen. */
	hide(chatId: string): void;
	navigate(chatId: string, address: string): Promise<void>;
	back(chatId: string): void;
	forward(chatId: string): void;
	reload(chatId: string): void;
	/** The user takes the page over from the agent. */
	takeControl(chatId: string): void;
	/** The user hands the page back to the agent. */
	handBack(chatId: string): void;
	/** The panel closed: the page and its memory go. */
	close(chatId: string): void;
	/** Sign-ins, cookies, storage and cache of the built-in browser. */
	clearData(): Promise<void>;
	/** Asks for the current state of a chat's page (answered as an event). */
	refresh(chatId: string): void;
	onEvent(listener: (event: BrowserPanelEvent) => void): () => void;
}

/** What the page hears about computer use: who holds the computer in a chat, or that the status changed. */
export type ComputerUseEvent =
	| {
			readonly kind: "banner";
			readonly chatId: string;
			readonly banner: ComputerBanner;
	  }
	| { readonly kind: "status" };

/**
 * Opt-in computer use on a Mac (docs/computer-use-review.md): the Settings
 * section's switch, its permission flow and audit list, and the chat banner's
 * Stop and Hand back. Absent on other systems and in older apps.
 */
export interface ComputerUseBridge {
	status(): Promise<ComputerUseStatus>;
	/** Asks the helper what macOS has allowed it, then answers the status. */
	refresh(): Promise<ComputerUseStatus>;
	setEnabled(enabled: boolean): Promise<ComputerUseStatus>;
	/** Opens the System Settings pane for one permission. */
	openPane(pane: "accessibility" | "screen"): void;
	/** The local audit list, newest first: app, tool and time, never what was seen or typed. */
	audit(): Promise<readonly ComputerAuditEntry[]>;
	clearAudit(): Promise<void>;
	/** Apps the person chose "Always allow" for (ordinary apps only), newest last. Absent in older apps. */
	alwaysAllowed?(): Promise<readonly { name: string; bundleId: string }[]>;
	/** Takes an app (its bundle id) off that list; answers the list now. Absent in older apps. */
	removeAlwaysAllowed?(
		app: string,
	): Promise<readonly { name: string; bundleId: string }[]>;
	/** The person takes the computer back from the agent. */
	stop(chatId: string): void;
	/** The person hands it back. */
	handBack(chatId: string): void;
	/** Who holds the computer in a chat now (a page opened after the last push asks). Absent in older apps. */
	banner?(chatId: string): Promise<ComputerBanner>;
	onEvent(listener: (event: ComputerUseEvent) => void): () => void;
}

/** What the Terminal tab is told about a chat's shell; pushed by the app to the page that opened it. */
export type TerminalPanelEvent =
	| { readonly chatId: string; readonly kind: "data"; readonly data: string }
	| {
			readonly chatId: string;
			readonly kind: "exit";
			readonly code: number | null;
	  };

/**
 * A real shell (a pty) per chat on this computer, started in the chat's
 * worktree. The page names a folder this computer picked and the chat; the
 * app works out the path. Output stays in the app's memory and on the page:
 * it is not saved and not sent to the server.
 */
export interface TerminalPanelBridge {
	/** Starts the chat's shell or attaches to the one it has; `replay` is its output so far. */
	open(input: {
		folder: string;
		sessionId: string;
		cols: number;
		rows: number;
	}): Promise<{ replay: string }>;
	write(sessionId: string, data: string): void;
	resize(sessionId: string, cols: number, rows: number): void;
	/** The tab closed: the shell goes. */
	close(sessionId: string): void;
	onEvent(listener: (event: TerminalPanelEvent) => void): () => void;
}

/** What the page gets from pairing (pairLocalDeviceFn) and hands to the app as is. */
export type DevicePairing = {
	readonly deviceId: string;
	/** The device identity: kept in the OS keychain, never shown or read back. */
	readonly identity: string;
	readonly edgeUrl: string;
	readonly expiresAt: number;
};

/** This computer's side of local chats, as the page shows it (never a key or an identity). */
/** A login found on this computer that "Use it" can take into the keychain. */
export type LocalLoginSource = "codex-cli" | "xai-env" | "grok-cli";

/** Whether a chat's recorded folder can be used on this computer now. */
export type ChatFolderStatus = "allowed" | "not-picked" | "gone";

/** The answer of choosing a chat's folder again (see `chooseChatFolder`). */
export type ChooseChatFolderOutcome =
	| {
			readonly status: "allowed";
			readonly folder: string;
			readonly verified: "repository" | "history" | "confirmed";
	  }
	| { readonly status: "canceled" }
	| {
			readonly status: "refused";
			readonly reason: string;
			readonly message: string;
	  };

export type LocalChatsState = {
	readonly paired: boolean;
	readonly deviceId: string | null;
	/**
	 * The computer this app was last paired as (kept after an unpair that was
	 * not the person's choice, so it is renewed rather than added again).
	 * Absent in older apps.
	 */
	readonly lastDeviceId?: string | null;
	/**
	 * A random id of this install, sent when pairing so the server can tell the
	 * same computer pairing again from a second one. Absent in older apps.
	 */
	readonly computerKey?: string;
	/**
	 * False once the person turned this computer off: the page does not pair
	 * it by itself until they turn it on. Absent in older apps, which have
	 * no automatic pairing.
	 */
	readonly autoPair?: boolean;
	/** When the identity must be renewed by (ms); null when not paired. */
	readonly expiresAt: number | null;
	readonly runner: "off" | "running" | "refused";
	/** The runner stopped by itself and is starting again (the page shows Reconnecting, not Working). Absent in older apps. */
	readonly restarting?: boolean;
	/** Local chats running on this computer now. */
	readonly running: number;
	readonly message?: string;
	/** Providers with a key (or a plan's sign-in) saved on this computer. */
	readonly providers: readonly LocalProvider[];
	/** The Claude Code CLI found on this computer (its version), if any. */
	readonly claudeCode?: string | null;
	/**
	 * Whether that CLI is signed in (`claude auth status`): "unknown" when the
	 * CLI cannot say. Absent in older apps. Signed out, "claude-code" is not
	 * among `providers`.
	 */
	readonly claudeCodeAuth?: "signed-in" | "signed-out" | "unknown";
	/** CLIs and keys found here: presence and versions only, no token. */
	readonly logins?: {
		readonly codexCli: {
			readonly version: string | null;
			readonly login: boolean;
		};
		readonly grokCli: {
			readonly version: string | null;
			/** A Grok CLI sign-in we can use. */
			readonly login: boolean;
			/** A Grok CLI login file we cannot use. Absent in older apps. */
			readonly unusable?: boolean;
		};
		readonly xaiEnvKey: boolean;
	};
	/** Providers whose login was found here and is not in use yet. */
	readonly detected?: readonly LocalProvider[];
	/**
	 * Git on this computer (its version), or null when the app found none:
	 * local chats need it (each chat works in a git worktree). Absent in
	 * older apps, which did not look.
	 */
	readonly git?: string | null;
	/** Windows: Git Bash (Git for Windows), which runs the agent's commands. */
	readonly gitBash?: boolean;
	/**
	 * Where keys are kept: "system" is the OS keychain (encrypted); "none" is
	 * a Linux without a keyring, where they are only obfuscated on disk.
	 */
	readonly keychain?: "system" | "none";
	/** A plan's own models (the ChatGPT plan's catalog), as the app last read them. */
	readonly planModels?: Partial<
		Record<LocalProvider, readonly LocalPlanModel[]>
	>;
	/**
	 * A ChatGPT sign-in in progress (the code to approve at the link), or why
	 * the last one failed. Absent in older apps.
	 */
	readonly codexSignIn?:
		| {
				readonly status: "pending";
				readonly userCode: string;
				readonly verificationUrl: string;
		  }
		| { readonly status: "failed"; readonly message: string };
	/**
	 * Grok's own sign-in on this computer: possible ("ready"), ended by xAI
	 * ("signed-out"), in progress, or why the last one failed. Absent in older
	 * apps, which cannot make one.
	 */
	readonly grokSignIn?:
		| { readonly status: "ready" | "signed-out" }
		| {
				readonly status: "pending";
				readonly userCode: string;
				readonly verificationUrl: string;
		  }
		| { readonly status: "failed"; readonly message: string };
	/** Grok here is on the person's plan, not an xAI key. Absent for a key, and in older apps. */
	readonly grokPlan?: true;
	/**
	 * Whether the person's other devices may use the chats on this computer,
	 * and whether it asks before a new one. Kept here. Absent in older apps.
	 */
	readonly chatAccess?: {
		readonly allowed: boolean;
		readonly askFirst: boolean;
	};
	/** Folders the user picked on this computer; only these may be worked in. */
	readonly folders: readonly string[];
	/**
	 * Picked folders where the user turned the default-branch push guard OFF.
	 * Absent or not listed: the guard is on (the default). The cloud's
	 * project setting never decides this. Absent in older apps.
	 */
	readonly defaultPushGuardOff?: readonly string[];
};

/**
 * Claude Code on this computer: found, its version read, updated with one
 * click after a native question, or by itself when it is too old for a listed
 * model. Older apps also report Codex and Grok, which the page ignores.
 * Everything runs in the app's main process; nothing about the tools goes to
 * the ytimesy server. Absent in older apps.
 */
export interface CliToolsBridge {
	status(): Promise<CliToolsState>;
	/** Looks again and reads the newest versions again. */
	refresh(): Promise<CliToolsState>;
	/** The tool's id only: the app picks the command itself. */
	update(id: CliId): Promise<CliUpdateResult>;
	/** Whether Claude Code updates by itself. Absent in older apps, which never do. */
	setAutoUpdate?(on: boolean): Promise<CliToolsState>;
	onState(listener: (state: CliToolsState) => void): () => void;
	onProgress(listener: (progress: CliUpdateProgress) => void): () => void;
}

export interface LocalChatsBridge {
	/** The command line tools on this computer. Absent in older apps. */
	cliTools?: CliToolsBridge;
	status(): Promise<LocalChatsState>;
	pair(pairing: DevicePairing): Promise<LocalChatsState>;
	/**
	 * Forgets this computer's pairing for a reason that is not the person's
	 * choice (the page pairs it again by itself); the reason, if any, is what
	 * Settings then says.
	 */
	unpair(reason?: string): Promise<LocalChatsState>;
	/**
	 * The person's choice (Settings > This computer > Turn off, or a computer
	 * they removed): unpaired and remembered, so nothing pairs it again until
	 * `pair` is called by their "Turn on". Absent in older apps.
	 */
	turnOff?(reason?: string): Promise<LocalChatsState>;
	/** Changes `chatAccess`; the running chats follow at once. Absent in older apps. */
	setChatAccess?(access: {
		readonly allowed?: boolean;
		readonly askFirst?: boolean;
	}): Promise<LocalChatsState>;
	/** Saves (or with null removes) a provider's key in the OS keychain. */
	setModelKey(
		provider: LocalProvider,
		key: string | null,
	): Promise<LocalChatsState>;
	/**
	 * Starts signing in to the user's ChatGPT plan on this computer (Codex):
	 * the state carries the code to approve; the app finishes by itself.
	 * Absent in older apps.
	 */
	codexSignIn?(): Promise<LocalChatsState>;
	/** Forgets the ChatGPT plan's sign-in on this computer. */
	codexSignOut?(): Promise<LocalChatsState>;
	/**
	 * Starts signing in to the user's Grok plan on this computer: the state
	 * carries the code to approve; the app finishes by itself and keeps the
	 * sign-in alive. Absent in older apps.
	 */
	grokSignIn?(): Promise<LocalChatsState>;
	/** Looks again for the Claude Code CLI (and, in newer apps, Git) on this computer. */
	checkClaudeCode?(): Promise<LocalChatsState>;
	/**
	 * Uses a login found on this computer: reads it now, keeps it in the
	 * keychain. Never sent anywhere. Absent in older apps.
	 */
	useLogin?(source: LocalLoginSource): Promise<LocalChatsState>;
	/**
	 * The coding agents' sessions on this computer ("Continue a session"),
	 * read only. Titles are content: the answer goes to this page only. Absent
	 * in older apps.
	 */
	agentSessions?: {
		list(request?: AgentSessionsRequest): Promise<AgentSessionsAnswer>;
		/**
		 * Reads one listed session in full (one at a time) and keeps it in the
		 * app until `adopt` makes it a chat. Needs local storage.
		 */
		prepare(id: string): Promise<PrepareImportAnswer>;
		/**
		 * Makes the prepared session a chat on this computer now (the bulk
		 * import's own chat id and store writes, so a session already imported
		 * opens its existing chat) and answers the chat's id. `asNew` ("Import as
		 * new chat"): when that chat was continued here and the original is newer,
		 * a second chat of its own is made and the first is left as it was. An
		 * older app ignores it (and never marks a row `newer`).
		 */
		adopt(
			importId: string,
			options?: { readonly asNew?: boolean },
		): Promise<AdoptImportAnswer>;
		/**
		 * The bulk import: every listed session (the newest 300) as a local chat,
		 * one at a time in the background, content only into the local store.
		 * Counts and states only come back. Absent in older apps.
		 */
		importStatus?(): Promise<SessionImportStatus>;
		importStart?(): Promise<SessionImportStatus>;
		importCancel?(): Promise<SessionImportStatus>;
		onImportProgress?(
			listener: (status: SessionImportStatus) => void,
		): () => void;
		/**
		 * Keeping the sessions up to date by itself (on after the first import
		 * finishes, the person's choice after that). The page nudges the app at
		 * start, on focus and on a timer while it is visible; the app decides
		 * whether to look. Counts and times only. Absent in older apps.
		 */
		syncStatus?(): Promise<SessionSyncStatus>;
		syncSet?(enabled: boolean): Promise<SessionSyncStatus>;
		syncNudge?(
			trigger: "start" | "focus" | "tick",
			visible: boolean,
		): Promise<unknown>;
		onSyncProgress?(listener: (status: SessionSyncStatus) => void): () => void;
	};
	/**
	 * Turns the default-branch push guard on (true, the default) or off
	 * (false) for a picked folder; kept in the app's own store. Absent in
	 * older apps.
	 */
	setDefaultPushGuard?(
		folder: string,
		guard: boolean,
	): Promise<LocalChatsState>;
	/** This computer's memory while the system says it is low, with the repository of a picked folder; null while it is not low. Absent in older apps. */
	memoryLoad?(folder?: string): Promise<MemoryLoad | null>;
	/**
	 * Allows the folder of a chat continued from a coding session (the first
	 * message is the person's intent). The app reads the folder from its own
	 * store by chat id, never from the page, and refuses a folder that is
	 * gone, unreadable, or too broad (home, a drive, a system folder).
	 * `withoutFiles` allows the app's own empty folder instead. Absent in
	 * older apps.
	 */
	allowChatFolder?(
		chatId: string,
		options?: { withoutFiles?: boolean },
	): Promise<AllowChatFolderResult>;
	/**
	 * A chat's recorded folder is not one this computer picked: the person
	 * chooses it again in the native dialog. The app allows the chosen folder
	 * only after it is shown to be the chat's project (same GitHub repository,
	 * else the same first commit, else a native one-line question showing the
	 * path); nothing the page sends is allowed by itself. `repository` is the
	 * chat's `owner/name` when known and is only compared with, never trusted.
	 * Absent in older apps.
	 */
	chooseChatFolder?(input: {
		folder: string;
		repository: string | null;
	}): Promise<ChooseChatFolderOutcome>;
	/** Whether a chat's recorded folder is usable here, not picked yet, or gone. Absent in older apps. */
	chatFolderStatus?(folder: string): Promise<ChatFolderStatus>;
	/** Opens the folder dialog; the picked folder becomes allowed. */
	addFolder(): Promise<{
		folder: string | null;
		state: LocalChatsState;
		/** Set when the app cannot open the folder yet (the macOS privacy prompt): a short line and its tooltip. */
		access?: { message: string; detail: string } | null;
	}>;
	removeFolder(folder: string): Promise<LocalChatsState>;
	/** Claims now (after a send from this computer), not at the next poll. */
	wake(): void;
	/** Pushes a local chat's branch with the user's git (Move to cloud). */
	/**
	 * A local chat's approved push card: that commit to that branch, with the
	 * user's git (pushApprovedLocally). Only in a folder this computer picked.
	 */
	pushApproved?(input: {
		readonly folder: string;
		readonly owner: string;
		readonly name: string;
		readonly branch: string;
		readonly oldId: string;
		readonly newId: string;
	}): Promise<{ answer: "pushed" | "outdated" | "failed"; detail: string }>;
	/**
	 * A push card of a chat on this computer (the chat's content stays here,
	 * so the app keeps the request: local-push-requests.ts). `status` reads
	 * it; `push` pushes that exact commit with the user's git after a native
	 * question; `always` does the same and turns the folder's default-branch
	 * guard off, so the project's agents push there without asking again;
	 * `cancel` is Deny. Absent in older apps.
	 */
	pushRequest?(input: {
		readonly folder: string;
		readonly chatId: string;
		readonly requestId: string;
		readonly action: "status" | "push" | "always" | "cancel";
	}): Promise<
		| { readonly answer: "pending" }
		| {
				readonly answer:
					| "pushed"
					| "failed"
					| "cancelled"
					| "outdated"
					| "expired";
				readonly detail: string;
		  }
	>;
	/**
	 * Where a file the person dropped or picked is on this computer; "" when it
	 * is not a file on disk (a pasted picture). Absent in older apps.
	 */
	pathOfFile?(file: File): string;
	/**
	 * Shows a local chat's worktree in the file manager. The app works the
	 * path out itself from a picked folder and the chat id; absent in older
	 * apps.
	 */
	revealChat?(folder: string, sessionId: string): Promise<void>;
	/**
	 * The notes of chats on this computer (plain Markdown under the app's data
	 * folder, never sent to ytimesy): what the Memory page and Settings read and
	 * edit. Absent in older apps.
	 */
	readonly memory?: {
		read(): Promise<{
			enabled: boolean;
			files: { path: string; content: string }[];
		}>;
		edit(
			edit: import("./memory-edit").MemoryEdit,
		): Promise<
			| { ok: true; added?: { path: string; line: number; text: string } }
			| { ok: false; error: string }
		>;
		history(
			path: string,
		): Promise<
			{ hash: string; message: string; committedAt: number; patch: string }[]
		>;
		undo(path: string, text: string): Promise<{ removed: boolean }>;
		clear(): Promise<void>;
		setEnabled(enabled: boolean): Promise<void>;
	};
	/**
	 * The files of a local chat's worktree on this computer, as relative paths
	 * (the Files tab). The app works the directory out itself from a picked
	 * folder and the chat id; absent in older apps.
	 */
	listChatFiles?(
		folder: string,
		sessionId: string,
	): Promise<{ paths: string[]; truncated: boolean }>;
	/** One file of that worktree: its text, or why it has none. */
	readChatFile?(
		folder: string,
		sessionId: string,
		relativePath: string,
	): Promise<
		| { text: string; truncated: boolean; version?: string }
		| { binary: true }
		| { tooLarge: true }
	>;
	/**
	 * An image an agent names in the chat, as a data URL: a relative path of that
	 * worktree, or a full path inside it or a temporary folder of this computer
	 * (where agents keep screenshots). Nothing else opens. Absent in older apps.
	 */
	readChatImage?(
		folder: string,
		sessionId: string,
		imagePath: string,
	): Promise<{ dataUrl: string } | { tooLarge: true }>;
	/**
	 * Opens a file of that worktree outside the page: a video, sound, image or
	 * PDF in its own app, anything else shown in its folder and never run.
	 * Absent in older apps.
	 */
	openChatFile?(
		folder: string,
		sessionId: string,
		filePath: string,
	): Promise<void>;
	/**
	 * Saves the user's edit of one existing text file of that worktree. `base`
	 * is the version the page read (or `overwrite`: keep mine over a changed
	 * file). A file that changed on disk is not written: `conflict`. Never
	 * commits; throws a short reason when the file is refused. Absent in
	 * older apps (Files then shows the file read-only).
	 */
	writeChatFile?(
		folder: string,
		sessionId: string,
		relativePath: string,
		text: string,
		base: { version: string } | { overwrite: true },
	): Promise<
		{ saved: true; version: string } | { conflict: true; version: string }
	>;
	/**
	 * What the worktree has changed since its last commit, one entry per file
	 * with its patch (the Diffs tab shows a saved edit there). Absent in older
	 * apps.
	 */
	readChatChanges?(
		folder: string,
		sessionId: string,
	): Promise<readonly import("./session-item").FileChangeEntry[]>;
	pushChatBranch(input: {
		readonly folder: string;
		readonly sessionId: string;
	}): Promise<{ branch: string }>;
	/**
	 * A cloud chat comes to this computer: fetches its branch with the user's
	 * git and makes the chat's worktree in a picked folder. Absent in older
	 * apps (the computer's runner then does it before the chat's first turn).
	 */
	adoptCloudBranch?(input: {
		readonly folder: string;
		readonly sessionId: string;
		readonly branch: string;
	}): Promise<{ branch: string }>;
	onStatus(listener: (state: LocalChatsState) => void): () => void;
	/**
	 * The items of a turn running on this computer, as the runner makes them,
	 * before the server has them (local-progress.ts shows them in the open chat).
	 */
	onTurnProgress?(listener: (event: unknown) => void): () => void;
}

declare global {
	interface Window {
		ytimesyDesktop?: DesktopBridge;
	}
}

/** The bridge, when this page runs in a desktop app this page understands. */
export function desktopBridge(): DesktopBridge | null {
	if (typeof window === "undefined") return null;
	const bridge = window.ytimesyDesktop;
	return bridge && bridge.version >= DESKTOP_BRIDGE_VERSION ? bridge : null;
}

/**
 * The inline <head> script (no-snap-first-paint): marks `<html>` with
 * `data-desktop` before the first paint, so CSS shows the desktop's controls
 * from the start. Self-contained: it runs as `(${fn})()`.
 */
export function markDesktopDocument() {
	try {
		// 1 is DESKTOP_BRIDGE_VERSION (this runs inlined, without imports).
		if ((window.ytimesyDesktop?.version ?? 0) >= 1) {
			document.documentElement.setAttribute("data-desktop", "");
			const platform = window.ytimesyDesktop?.platform;
			if (platform)
				document.documentElement.setAttribute(
					"data-desktop-platform",
					platform,
				);
		}
	} catch {
		// A page without the bridge keeps the browser's controls.
	}
}

export const DESKTOP_MARK_SCRIPT = `(${markDesktopDocument})()`;
