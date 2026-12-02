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
	// Local chats on this computer (docs/local-execution.md).
	localStatus: "ytimesy:local-status",
	localPair: "ytimesy:local-pair",
	localUnpair: "ytimesy:local-unpair",
	localTurnOff: "ytimesy:local-turn-off",
	localSetKey: "ytimesy:local-set-key",
	localAddFolder: "ytimesy:local-add-folder",
	localRemoveFolder: "ytimesy:local-remove-folder",
	localWake: "ytimesy:local-wake",
	localSetDefaultPushGuard: "ytimesy:local-set-default-push-guard",
	localPushBranch: "ytimesy:local-push-branch",
	localAdoptBranch: "ytimesy:local-adopt-branch",
	localRevealChat: "ytimesy:local-reveal-chat",
	localListChatFiles: "ytimesy:local-list-chat-files",
	localReadChatFile: "ytimesy:local-read-chat-file",
	localPushApproved: "ytimesy:local-push-approved",
	localCodexSignIn: "ytimesy:local-codex-sign-in",
	localCodexSignOut: "ytimesy:local-codex-sign-out",
	localCheckClaudeCode: "ytimesy:local-check-claude-code",
	localUseLogin: "ytimesy:local-use-login",
	/** A page's notification was clicked: bring its window back (even from the tray). */
	focusWindow: "ytimesy:focus-window",
	/** Pushed to app pages whenever the runner or the saved state changes. */
	localState: "ytimesy:local-state",
} as const;

/** Values the main process hands the preload script on its command line. */
export const PRELOAD_ARGUMENT = {
	appOrigin: "ytimesy-app-origin",
	appVersion: "ytimesy-app-version",
} as const;
