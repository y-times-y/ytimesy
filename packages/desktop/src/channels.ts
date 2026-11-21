/** IPC channel names shared by the preload script and the main process. */
export const CHANNELS = {
	listSessions: "ytimesy:local-sessions",
	planHandoff: "ytimesy:handoff-plan",
	runHandoff: "ytimesy:handoff-run",
	cancelHandoff: "ytimesy:handoff-cancel",
	handoffProgress: "ytimesy:handoff-progress",
	/** What the app saw, for the page's analytics (consent applies there). */
	appEvent: "ytimesy:app-event",
} as const;

/** Values the main process hands the preload script on its command line. */
export const PRELOAD_ARGUMENT = {
	appOrigin: "ytimesy-app-origin",
	appVersion: "ytimesy-app-version",
} as const;
