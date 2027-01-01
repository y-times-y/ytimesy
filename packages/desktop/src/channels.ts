/** IPC channel names shared by the preload script and the main process. */
export const CHANNELS = {
	/** The welcome screen asks the app to sign in with GitHub or Google in the browser. */
	signIn: "ytimesy:sign-in",
	listSessions: "ytimesy:local-sessions",
	planHandoff: "ytimesy:handoff-plan",
	runHandoff: "ytimesy:handoff-run",
	cancelHandoff: "ytimesy:handoff-cancel",
	handoffProgress: "ytimesy:handoff-progress",
	/** What the app saw, for the page's analytics (consent applies there). */
	appEvent: "ytimesy:app-event",
	/** A clicked link did not reach the browser (main to the page), and the page's Open retry (page to main). */
	linkFailed: "ytimesy:link-failed",
	openLink: "ytimesy:open-link",
	// Local chats on this computer (docs/local-execution.md).
	localStatus: "ytimesy:local-status",
	localPair: "ytimesy:local-pair",
	localUnpair: "ytimesy:local-unpair",
	localTurnOff: "ytimesy:local-turn-off",
	localSetChatAccess: "ytimesy:local-set-chat-access",
	localSetKey: "ytimesy:local-set-key",
	localAddFolder: "ytimesy:local-add-folder",
	localMemoryLoad: "ytimesy:local-memory-load",
	localAllowChatFolder: "ytimesy:local-allow-chat-folder",
	localChooseChatFolder: "ytimesy:local-choose-chat-folder",
	localChatFolderStatus: "ytimesy:local-chat-folder-status",
	localRemoveFolder: "ytimesy:local-remove-folder",
	localWake: "ytimesy:local-wake",
	/** This computer's turn items, main to the app's own window (never the built-in browser). */
	localTurnProgress: "ytimesy:local-turn-progress",
	/** Whether the page may use the local chat store now (the main process decides; pushed on change). */
	chatsState: "ytimesy:chats-state",
	// The local chat store's reads for the app's own page (phase 2).
	chatsList: "ytimesy:chats-list",
	chatsPage: "ytimesy:chats-page",
	chatsSince: "ytimesy:chats-since",
	chatsDetail: "ytimesy:chats-detail",
	chatsBlob: "ytimesy:chats-blob",
	/** The sidebar's text search over chats held on this computer: the query and the hits stay here. */
	chatsSearch: "ytimesy:chats-search",
	chatsRememberView: "ytimesy:chats-remember-view",
	chatsHide: "ytimesy:chats-hide",
	chatsRename: "ytimesy:chats-rename",
	/** Move to computer (local-only mode): read the cloud chat, write it here, then delete the cloud copy. */
	chatsMoveToComputer: "ytimesy:chats-move-to-computer",
	/** The projects of this computer (local-only mode): list, make, remove, and the computer Y² switch. */
	/** The tokens of the chats this computer alone holds, per day and model (the Usage tab). */
	chatsUsage: "ytimesy:chats-usage",
	chatsProjects: "ytimesy:chats-projects",
	chatsAddProject: "ytimesy:chats-add-project",
	chatsRemoveProject: "ytimesy:chats-remove-project",
	chatsSetProjectY2: "ytimesy:chats-set-project-y2",
	chatsSuperAgent: "ytimesy:chats-super-agent",
	/** A send to a chat on this computer: the turn starts here at once (phase 2). */
	chatsSend: "ytimesy:chats-send",
	/** The chat's messages waiting on this computer behind a running turn. */
	chatsQueued: "ytimesy:chats-queued",
	/** Stop for a chat whose turn runs on this computer alone (local-only chats): the server cannot reach it. */
	chatsStop: "ytimesy:chats-stop",
	chatsWakes: "ytimesy:chats-wakes",
	/** The person types in a chat that runs here: its Claude Code starts and waits for the message. */
	chatsReady: "ytimesy:chats-ready",
	/** The coding-agent sessions on this computer ("Continue a session"). App pages only; content goes to the page, never the server. */
	localAgentSessions: "ytimesy:local-agent-sessions",
	/** Reads one listed session to continue it (one at a time); the history stays in the app until the first send. */
	localAgentSessionsPrepare: "ytimesy:local-agent-sessions-prepare",
	/** The prepared session's items, to show the thread before the first message (app pages only). */
	localAgentSessionsAdopt: "ytimesy:local-agent-sessions-adopt",
	/** Bulk import of the listed sessions as local chats: status, start, cancel and a progress push (app pages only; counts, never content). */
	localAgentSessionsImportStatus: "ytimesy:local-agent-sessions-import-status",
	localAgentSessionsImportStart: "ytimesy:local-agent-sessions-import-start",
	localAgentSessionsImportCancel: "ytimesy:local-agent-sessions-import-cancel",
	localAgentSessionsImportProgress:
		"ytimesy:local-agent-sessions-import-progress",
	/** Keeping the sessions up to date by itself: status, the person's on/off choice, a nudge to look (app start, focus, the timer) and a status push (app pages only; counts and times, never content). */
	localAgentSessionsSyncStatus: "ytimesy:local-agent-sessions-sync-status",
	localAgentSessionsSyncSet: "ytimesy:local-agent-sessions-sync-set",
	localAgentSessionsSyncNudge: "ytimesy:local-agent-sessions-sync-nudge",
	localAgentSessionsSyncProgress: "ytimesy:local-agent-sessions-sync-progress",
	localSetDefaultPushGuard: "ytimesy:local-set-default-push-guard",
	localPushBranch: "ytimesy:local-push-branch",
	localAdoptBranch: "ytimesy:local-adopt-branch",
	localRevealChat: "ytimesy:local-reveal-chat",
	/** Memory of chats on this computer (the Memory page and Settings; app pages only). */
	localMemoryRead: "ytimesy:local-memory-read",
	localMemoryEdit: "ytimesy:local-memory-edit",
	localMemoryHistory: "ytimesy:local-memory-history",
	localMemoryUndo: "ytimesy:local-memory-undo",
	localMemoryClear: "ytimesy:local-memory-clear",
	localMemorySetEnabled: "ytimesy:local-memory-set-enabled",
	localListChatFiles: "ytimesy:local-list-chat-files",
	localReadChatFile: "ytimesy:local-read-chat-file",
	localReadChatImage: "ytimesy:local-read-chat-image",
	localOpenChatFile: "ytimesy:local-open-chat-file",
	localWriteChatFile: "ytimesy:local-write-chat-file",
	localReadChatChanges: "ytimesy:local-read-chat-changes",
	localPushApproved: "ytimesy:local-push-approved",
	/** A push card of a chat on this computer: its state, Approve, Approve and always allow, Deny (app pages only). */
	localPushRequest: "ytimesy:local-push-request",
	localCodexSignIn: "ytimesy:local-codex-sign-in",
	localCodexSignOut: "ytimesy:local-codex-sign-out",
	localGrokSignIn: "ytimesy:local-grok-sign-in",
	localCheckClaudeCode: "ytimesy:local-check-claude-code",
	localUseLogin: "ytimesy:local-use-login",
	// The command line tools on this computer (docs/local-execution.md, "Command line tools"). App pages only.
	localCliToolsStatus: "ytimesy:local-cli-tools-status",
	localCliToolsRefresh: "ytimesy:local-cli-tools-refresh",
	localCliToolsUpdate: "ytimesy:local-cli-tools-update",
	localCliToolsAutoUpdate: "ytimesy:local-cli-tools-auto-update",
	/** Pushed to app pages: the tools' state changed (a newest version arrived, an update ended). */
	localCliToolsState: "ytimesy:local-cli-tools-state",
	/** Pushed to app pages while an update runs: one short line at a time. */
	localCliToolsProgress: "ytimesy:local-cli-tools-progress",
	/** A page's notification was clicked: bring its window back (even from the tray). */
	focusWindow: "ytimesy:focus-window",
	/** macOS: a press on the empty top bar starts moving the window until the page ends it. */
	/** Whether anyone can see the window (window-seen.ts), main to the page. */
	windowSeen: "ytimesy:window-seen",
	windowDragStart: "ytimesy:window-drag-start",
	windowDragEnd: "ytimesy:window-drag-end",
	/** macOS: a double-click on the empty top bar zooms the window like a title bar. */
	windowZoom: "ytimesy:window-zoom",
	/** The app's version, channel and build commit, for Settings (app pages only). */
	appInfo: "ytimesy:app-info",
	/** The app updater's state, and its two actions (app pages only). */
	updateState: "ytimesy:update-state",
	updateEvent: "ytimesy:update-event",
	updateInstall: "ytimesy:update-install",
	updateCheck: "ytimesy:update-check",
	updateLater: "ytimesy:update-later",
	updateInstallWhenIdle: "ytimesy:update-install-when-idle",
	updateCancelWait: "ytimesy:update-cancel-wait",
	updateSetChannel: "ytimesy:update-set-channel",
	/** Pushed to app pages whenever the runner or the saved state changes. */
	localState: "ytimesy:local-state",
	// The built-in browser panel (docs/local-execution.md). App pages only.
	browserShow: "ytimesy:browser-show",
	browserHide: "ytimesy:browser-hide",
	browserNavigate: "ytimesy:browser-navigate",
	browserBack: "ytimesy:browser-back",
	browserForward: "ytimesy:browser-forward",
	browserReload: "ytimesy:browser-reload",
	browserTakeControl: "ytimesy:browser-take-control",
	browserHandBack: "ytimesy:browser-hand-back",
	browserClose: "ytimesy:browser-close",
	browserClear: "ytimesy:browser-clear",
	browserRefresh: "ytimesy:browser-refresh",
	/** Pushed to app pages: the page's address, title and who holds it. */
	browserEvent: "ytimesy:browser-event",
	// Opt-in computer use on a Mac (computer/controller.ts). App pages only.
	computerStatus: "ytimesy:computer-status",
	computerSetEnabled: "ytimesy:computer-set-enabled",
	computerRefresh: "ytimesy:computer-refresh",
	computerOpenPane: "ytimesy:computer-open-pane",
	computerAudit: "ytimesy:computer-audit",
	computerClearAudit: "ytimesy:computer-clear-audit",
	computerAlways: "ytimesy:computer-always",
	computerRemoveAlways: "ytimesy:computer-remove-always",
	computerStop: "ytimesy:computer-stop",
	computerHandBack: "ytimesy:computer-hand-back",
	/** Who holds the computer in a chat now, for a page that opened after the last push. */
	computerBanner: "ytimesy:computer-banner",
	/** Pushed to app pages: who holds the computer in a chat, and that the status changed. */
	computerEvent: "ytimesy:computer-event",
	// The Terminal tab of a chat on this computer: a real shell in its worktree. App pages only.
	terminalOpen: "ytimesy:terminal-open",
	terminalWrite: "ytimesy:terminal-write",
	terminalResize: "ytimesy:terminal-resize",
	terminalClose: "ytimesy:terminal-close",
	/** Pushed to the page that holds the terminal: output, or the shell's exit. */
	terminalEvent: "ytimesy:terminal-event",
	/** A problem the app page saw (a render error, a blank chat): class, frames and fixed words only (docs/diagnostics.md). */
	diagnosticsReport: "ytimesy:diagnostics-report",
	// Customizations (src/domain/mods-bridge.ts).
	modsRead: "ytimesy:mods-read",
	/** Pushed to the app's page when the mods folder or safe mode changes. */
	modsChanged: "ytimesy:mods-changed",
	/** Pushed to the app's page at the end of a Customize turn that changed something (before/after, Keep/Undo). */
	modsReview: "ytimesy:mods-review",
	modsPrepareCustomize: "ytimesy:mods-prepare-customize",
	modsUndo: "ytimesy:mods-undo",
	modsHistory: "ytimesy:mods-history",
	modsRestore: "ytimesy:mods-restore",
	modsSetSafeMode: "ytimesy:mods-set-safe-mode",
	/** The safe-mode shortcut, seen by the preload when the main process did not take it first. */
	modsSafeModeShortcut: "ytimesy:mods-safe-mode-shortcut",
	modsMarkGood: "ytimesy:mods-mark-good",
	modsCrashed: "ytimesy:mods-crashed",
	modsSetOn: "ytimesy:mods-set-on",
	modsReset: "ytimesy:mods-reset",
	modsRemove: "ytimesy:mods-remove",
	modsAdd: "ytimesy:mods-add",
	modsPreviewInstall: "ytimesy:mods-preview-install",
	modsConfirmInstall: "ytimesy:mods-confirm-install",
	modsCancelInstall: "ytimesy:mods-cancel-install",
	modsFetch: "ytimesy:mods-fetch",
	pluginsSetAllowed: "ytimesy:plugins-set-allowed",
	pluginsTrust: "ytimesy:plugins-trust",
	modsDataGet: "ytimesy:mods-data-get",
	modsDataCall: "ytimesy:mods-data-call",
	/** The page answers a plugin approval card (a real click only). */
	modsPluginApprovalAnswer: "ytimesy:mods-plugin-approval-answer",
	modsSetAutoApprovePlugins: "ytimesy:mods-set-auto-approve-plugins",
	/** Main to the page: a plugin published, or its data went away. */
	modsData: "ytimesy:mods-data",
} as const;

/** Values the main process hands the preload script on its command line. */
export const PRELOAD_ARGUMENT = {
	appOrigin: "ytimesy-app-origin",
	appVersion: "ytimesy-app-version",
	/** A driven run's stand-in computer helper (dev-hooks.ts devComputerFake): the page gets the computer bridge on any system. */
	devComputer: "ytimesy-dev-computer",
	/** The hidden probe window for the Customize self-check (mods/probe-window.ts): a bridge that only reads. */
	probe: "ytimesy-probe",
} as const;
