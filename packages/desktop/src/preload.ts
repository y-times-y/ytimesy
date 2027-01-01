/**
 * Gives ytimesy's own pages `window.ytimesyDesktop` (src/domain/desktop-bridge.ts).
 * Runs in every top-level page of the window, sign-in pages included, so it
 * exposes nothing unless the page is the app's origin; the main process
 * checks the sender's origin again on every call.
 */
import {
	contextBridge,
	ipcRenderer as realIpcRenderer,
	webUtils,
} from "electron";
import type {
	DesktopBridge,
	HandoffRequest,
} from "../../../src/domain/desktop-bridge.ts";
import { CHANNELS, PRELOAD_ARGUMENT } from "./channels.ts";
import { probeIpc, probeRefused } from "./mods/probe-ipc.ts";
import { isSafeModeShortcut } from "./mods/safe-mode-shortcut.ts";

function argument(name: string) {
	const prefix = `--${name}=`;
	return process.argv
		.find((value) => value.startsWith(prefix))
		?.slice(prefix.length);
}

/** The hidden probe window (mods/probe-window.ts) gets the same bridge, but its calls only read (mods/probe-ipc.ts). */
const probe = process.argv.includes(`--${PRELOAD_ARGUMENT.probe}`);
const ipcRenderer = probe ? probeIpc(realIpcRenderer) : realIpcRenderer;

const appOrigin = argument(PRELOAD_ARGUMENT.appOrigin);
const appVersion = argument(PRELOAD_ARGUMENT.appVersion) ?? "0.0.0";

// The origin of a blob: page is its creator's, so the scheme is checked too.
if (
	appOrigin &&
	window.location.origin === appOrigin &&
	(window.location.protocol === "https:" ||
		(window.location.protocol === "http:" &&
			["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname)))
) {
	// Nobody can see the window: the page's endless animations and its mods'
	// scenes stand still (src/features/app/window-seen.ts). No attribute: seen.
	let windowSeen = true;
	const markSeen = () => {
		const root = document.documentElement;
		if (!root) return;
		if (windowSeen) delete root.dataset.windowSeen;
		else root.dataset.windowSeen = "no";
	};
	ipcRenderer.on(CHANNELS.windowSeen, (_event, seen: unknown) => {
		windowSeen = seen !== false;
		markSeen();
	});
	// A page that draws itself anew replaces its root, and the mark with it.
	new MutationObserver(markSeen).observe(document, { childList: true });
	const bridge: DesktopBridge = {
		version: 1,
		...(probe ? ({ probeRefused: () => probeRefused } as object) : {}),
		platform: process.platform,
		appVersion,
		about: () => ipcRenderer.invoke(CHANNELS.appInfo),
		listLocalSessions: () => ipcRenderer.invoke(CHANNELS.listSessions),
		planHandoff: (request: HandoffRequest) =>
			ipcRenderer.invoke(CHANNELS.planHandoff, request),
		runHandoff: (request: HandoffRequest) =>
			ipcRenderer.invoke(CHANNELS.runHandoff, request),
		cancelHandoff: (code: string) =>
			ipcRenderer.invoke(CHANNELS.cancelHandoff, code),
		onHandoffProgress: (listener) => {
			const forward = (_event: unknown, line: unknown) => {
				if (typeof line === "string") listener(line);
			};
			ipcRenderer.on(CHANNELS.handoffProgress, forward);
			return () => {
				ipcRenderer.removeListener(CHANNELS.handoffProgress, forward);
			};
		},
		signIn: (provider) => ipcRenderer.invoke(CHANNELS.signIn, provider),
		focusWindow: () => ipcRenderer.send(CHANNELS.focusWindow),
		onLinkFailed: (listener) => {
			const forward = (_event: unknown, failure: unknown) => {
				const { url, reason } = (failure ?? {}) as {
					url?: unknown;
					reason?: unknown;
				};
				if (
					typeof url === "string" &&
					(reason === "failed" || reason === "blocked")
				)
					listener({ url, reason });
			};
			ipcRenderer.on(CHANNELS.linkFailed, forward);
			return () => {
				ipcRenderer.removeListener(CHANNELS.linkFailed, forward);
			};
		},
		openLink: (url) => ipcRenderer.invoke(CHANNELS.openLink, url),
		...(process.platform === "darwin"
			? {
					startWindowDrag: () => ipcRenderer.send(CHANNELS.windowDragStart),
					endWindowDrag: () => ipcRenderer.send(CHANNELS.windowDragEnd),
					zoomWindow: () => ipcRenderer.send(CHANNELS.windowZoom),
				}
			: {}),
		onAppEvent: (listener) => {
			const forward = (_event: unknown, name: unknown, why: unknown) => {
				if (typeof name === "string")
					listener(name as never, typeof why === "string" ? why : undefined);
			};
			ipcRenderer.on(CHANNELS.appEvent, forward);
			// The page is listening: the app hands over what it kept meanwhile.
			ipcRenderer.send(CHANNELS.appEvent);
			return () => {
				ipcRenderer.removeListener(CHANNELS.appEvent, forward);
			};
		},
	};
	const local: NonNullable<DesktopBridge["local"]> = {
		status: () => ipcRenderer.invoke(CHANNELS.localStatus),
		pair: (pairing) => ipcRenderer.invoke(CHANNELS.localPair, pairing),
		unpair: (reason) => ipcRenderer.invoke(CHANNELS.localUnpair, reason),
		turnOff: (reason) => ipcRenderer.invoke(CHANNELS.localTurnOff, reason),
		setChatAccess: (access) =>
			ipcRenderer.invoke(CHANNELS.localSetChatAccess, access),
		setModelKey: (provider, key) =>
			ipcRenderer.invoke(CHANNELS.localSetKey, { provider, key }),
		addFolder: () => ipcRenderer.invoke(CHANNELS.localAddFolder),
		memoryLoad: (folder) =>
			ipcRenderer.invoke(CHANNELS.localMemoryLoad, folder),
		allowChatFolder: (chatId, options) =>
			ipcRenderer.invoke(CHANNELS.localAllowChatFolder, { chatId, ...options }),
		chooseChatFolder: (input) =>
			ipcRenderer.invoke(CHANNELS.localChooseChatFolder, input),
		chatFolderStatus: (folder) =>
			ipcRenderer.invoke(CHANNELS.localChatFolderStatus, folder),
		removeFolder: (folder) =>
			ipcRenderer.invoke(CHANNELS.localRemoveFolder, folder),
		wake: () => ipcRenderer.send(CHANNELS.localWake),
		codexSignIn: () => ipcRenderer.invoke(CHANNELS.localCodexSignIn),
		codexSignOut: () => ipcRenderer.invoke(CHANNELS.localCodexSignOut),
		grokSignIn: () => ipcRenderer.invoke(CHANNELS.localGrokSignIn),
		checkClaudeCode: () => ipcRenderer.invoke(CHANNELS.localCheckClaudeCode),
		useLogin: (source) =>
			ipcRenderer.invoke(CHANNELS.localUseLogin, { source }),
		cliTools: {
			status: () => ipcRenderer.invoke(CHANNELS.localCliToolsStatus),
			refresh: () => ipcRenderer.invoke(CHANNELS.localCliToolsRefresh),
			update: (id) => ipcRenderer.invoke(CHANNELS.localCliToolsUpdate, id),
			setAutoUpdate: (on) =>
				ipcRenderer.invoke(CHANNELS.localCliToolsAutoUpdate, on),
			onState: (listener) => {
				const forward = (_event: unknown, value: unknown) => {
					if (value && typeof value === "object") listener(value as never);
				};
				ipcRenderer.on(CHANNELS.localCliToolsState, forward);
				return () => {
					ipcRenderer.removeListener(CHANNELS.localCliToolsState, forward);
				};
			},
			onProgress: (listener) => {
				const forward = (_event: unknown, value: unknown) => {
					if (value && typeof value === "object") listener(value as never);
				};
				ipcRenderer.on(CHANNELS.localCliToolsProgress, forward);
				return () => {
					ipcRenderer.removeListener(CHANNELS.localCliToolsProgress, forward);
				};
			},
		},
		agentSessions: {
			list: (request) =>
				ipcRenderer.invoke(CHANNELS.localAgentSessions, request),
			prepare: (id) =>
				ipcRenderer.invoke(CHANNELS.localAgentSessionsPrepare, id),
			adopt: (importId, options) =>
				ipcRenderer.invoke(
					CHANNELS.localAgentSessionsAdopt,
					options?.asNew ? { importId, asNew: true } : importId,
				),
			importStatus: () =>
				ipcRenderer.invoke(CHANNELS.localAgentSessionsImportStatus),
			importStart: () =>
				ipcRenderer.invoke(CHANNELS.localAgentSessionsImportStart),
			importCancel: () =>
				ipcRenderer.invoke(CHANNELS.localAgentSessionsImportCancel),
			onImportProgress: (listener) => {
				const forward = (_event: unknown, value: unknown) => {
					if (value && typeof value === "object") listener(value as never);
				};
				ipcRenderer.on(CHANNELS.localAgentSessionsImportProgress, forward);
				return () => {
					ipcRenderer.removeListener(
						CHANNELS.localAgentSessionsImportProgress,
						forward,
					);
				};
			},
			syncStatus: () =>
				ipcRenderer.invoke(CHANNELS.localAgentSessionsSyncStatus),
			syncSet: (enabled) =>
				ipcRenderer.invoke(CHANNELS.localAgentSessionsSyncSet, enabled),
			syncNudge: (trigger, visible) =>
				ipcRenderer.invoke(CHANNELS.localAgentSessionsSyncNudge, {
					trigger,
					visible,
				}),
			onSyncProgress: (listener) => {
				const forward = (_event: unknown, value: unknown) => {
					if (value && typeof value === "object") listener(value as never);
				};
				ipcRenderer.on(CHANNELS.localAgentSessionsSyncProgress, forward);
				return () => {
					ipcRenderer.removeListener(
						CHANNELS.localAgentSessionsSyncProgress,
						forward,
					);
				};
			},
		},
		setDefaultPushGuard: (folder, guard) =>
			ipcRenderer.invoke(CHANNELS.localSetDefaultPushGuard, { folder, guard }),
		pushChatBranch: (input) =>
			ipcRenderer.invoke(CHANNELS.localPushBranch, input),
		adoptCloudBranch: (input) =>
			ipcRenderer.invoke(CHANNELS.localAdoptBranch, input),
		pathOfFile: (file) => webUtils.getPathForFile(file),
		revealChat: (folder, sessionId) =>
			ipcRenderer.invoke(CHANNELS.localRevealChat, { folder, sessionId }),
		memory: {
			read: () => ipcRenderer.invoke(CHANNELS.localMemoryRead),
			edit: (edit) => ipcRenderer.invoke(CHANNELS.localMemoryEdit, edit),
			history: (path) =>
				ipcRenderer.invoke(CHANNELS.localMemoryHistory, { path }),
			undo: (path, text) =>
				ipcRenderer.invoke(CHANNELS.localMemoryUndo, { path, text }),
			clear: () => ipcRenderer.invoke(CHANNELS.localMemoryClear, {}),
			setEnabled: (enabled) =>
				ipcRenderer.invoke(CHANNELS.localMemorySetEnabled, { enabled }),
		},
		listChatFiles: (folder, sessionId) =>
			ipcRenderer.invoke(CHANNELS.localListChatFiles, { folder, sessionId }),
		readChatFile: (folder, sessionId, relativePath) =>
			ipcRenderer.invoke(CHANNELS.localReadChatFile, {
				folder,
				sessionId,
				relativePath,
			}),
		readChatImage: (folder, sessionId, imagePath) =>
			ipcRenderer.invoke(CHANNELS.localReadChatImage, {
				folder,
				sessionId,
				imagePath,
			}),
		openChatFile: (folder, sessionId, filePath) =>
			ipcRenderer.invoke(CHANNELS.localOpenChatFile, {
				folder,
				sessionId,
				filePath,
			}),
		writeChatFile: (folder, sessionId, relativePath, text, base) =>
			ipcRenderer.invoke(CHANNELS.localWriteChatFile, {
				folder,
				sessionId,
				relativePath,
				text,
				base,
			}),
		readChatChanges: (folder, sessionId) =>
			ipcRenderer.invoke(CHANNELS.localReadChatChanges, { folder, sessionId }),
		pushApproved: (input) =>
			ipcRenderer.invoke(CHANNELS.localPushApproved, input),
		pushRequest: (input) =>
			ipcRenderer.invoke(CHANNELS.localPushRequest, input),
		onTurnProgress: (listener) => {
			const forward = (_event: unknown, value: unknown) => listener(value);
			ipcRenderer.on(CHANNELS.localTurnProgress, forward);
			return () => {
				ipcRenderer.removeListener(CHANNELS.localTurnProgress, forward);
			};
		},
		onStatus: (listener) => {
			const forward = (_event: unknown, state: unknown) => {
				if (state && typeof state === "object") listener(state as never);
			};
			ipcRenderer.on(CHANNELS.localState, forward);
			return () => {
				ipcRenderer.removeListener(CHANNELS.localState, forward);
			};
		},
	};
	const browser: NonNullable<DesktopBridge["browser"]> = {
		show: (chatId, bounds) =>
			ipcRenderer.send(CHANNELS.browserShow, { chatId, bounds }),
		hide: (chatId) => ipcRenderer.send(CHANNELS.browserHide, { chatId }),
		navigate: (chatId, address) =>
			ipcRenderer.invoke(CHANNELS.browserNavigate, { chatId, address }),
		back: (chatId) => ipcRenderer.send(CHANNELS.browserBack, { chatId }),
		forward: (chatId) => ipcRenderer.send(CHANNELS.browserForward, { chatId }),
		reload: (chatId) => ipcRenderer.send(CHANNELS.browserReload, { chatId }),
		takeControl: (chatId) =>
			ipcRenderer.send(CHANNELS.browserTakeControl, { chatId }),
		handBack: (chatId) =>
			ipcRenderer.send(CHANNELS.browserHandBack, { chatId }),
		close: (chatId) => ipcRenderer.send(CHANNELS.browserClose, { chatId }),
		clearData: () => ipcRenderer.invoke(CHANNELS.browserClear),
		refresh: (chatId) => ipcRenderer.send(CHANNELS.browserRefresh, { chatId }),
		onEvent: (listener) => {
			const forward = (_event: unknown, value: unknown) => {
				if (value && typeof value === "object") listener(value as never);
			};
			ipcRenderer.on(CHANNELS.browserEvent, forward);
			return () => {
				ipcRenderer.removeListener(CHANNELS.browserEvent, forward);
			};
		},
	};
	const computer: NonNullable<DesktopBridge["computer"]> = {
		status: () => ipcRenderer.invoke(CHANNELS.computerStatus),
		refresh: () => ipcRenderer.invoke(CHANNELS.computerRefresh),
		setEnabled: (enabled) =>
			ipcRenderer.invoke(CHANNELS.computerSetEnabled, { enabled }),
		openPane: (pane) => ipcRenderer.send(CHANNELS.computerOpenPane, { pane }),
		audit: () => ipcRenderer.invoke(CHANNELS.computerAudit),
		clearAudit: () => ipcRenderer.invoke(CHANNELS.computerClearAudit),
		alwaysAllowed: () => ipcRenderer.invoke(CHANNELS.computerAlways),
		removeAlwaysAllowed: (app: string) =>
			ipcRenderer.invoke(CHANNELS.computerRemoveAlways, { app }),
		stop: (chatId) => ipcRenderer.send(CHANNELS.computerStop, { chatId }),
		handBack: (chatId) =>
			ipcRenderer.send(CHANNELS.computerHandBack, { chatId }),
		banner: (chatId) => ipcRenderer.invoke(CHANNELS.computerBanner, { chatId }),
		onEvent: (listener) => {
			const forward = (_event: unknown, value: unknown) => {
				if (value && typeof value === "object") listener(value as never);
			};
			ipcRenderer.on(CHANNELS.computerEvent, forward);
			return () => {
				ipcRenderer.removeListener(CHANNELS.computerEvent, forward);
			};
		},
	};
	const terminal: NonNullable<DesktopBridge["terminal"]> = {
		open: (input) => ipcRenderer.invoke(CHANNELS.terminalOpen, input),
		write: (sessionId, data) =>
			ipcRenderer.send(CHANNELS.terminalWrite, { sessionId, data }),
		resize: (sessionId, cols, rows) =>
			ipcRenderer.send(CHANNELS.terminalResize, { sessionId, cols, rows }),
		close: (sessionId) =>
			ipcRenderer.send(CHANNELS.terminalClose, { sessionId }),
		onEvent: (listener) => {
			const forward = (_event: unknown, value: unknown) => {
				if (value && typeof value === "object") listener(value as never);
			};
			ipcRenderer.on(CHANNELS.terminalEvent, forward);
			return () => {
				ipcRenderer.removeListener(CHANNELS.terminalEvent, forward);
			};
		},
	};
	const chats: NonNullable<DesktopBridge["chats"]> = {
		sideChats: true,
		list: () => ipcRenderer.invoke(CHANNELS.chatsList),
		page: (input) => ipcRenderer.invoke(CHANNELS.chatsPage, input),
		since: (input) => ipcRenderer.invoke(CHANNELS.chatsSince, input),
		detail: (input) => ipcRenderer.invoke(CHANNELS.chatsDetail, input),
		blob: (hash) => ipcRenderer.invoke(CHANNELS.chatsBlob, hash),
		search: (input) => ipcRenderer.invoke(CHANNELS.chatsSearch, input),
		rememberView: (note) =>
			ipcRenderer.invoke(CHANNELS.chatsRememberView, note),
		hide: (input) => ipcRenderer.invoke(CHANNELS.chatsHide, input),
		rename: (input) => ipcRenderer.invoke(CHANNELS.chatsRename, input),
		moveToComputer: (input) =>
			ipcRenderer.invoke(CHANNELS.chatsMoveToComputer, input),
		usage: () => ipcRenderer.invoke(CHANNELS.chatsUsage),
		projects: () => ipcRenderer.invoke(CHANNELS.chatsProjects),
		addProject: (input) => ipcRenderer.invoke(CHANNELS.chatsAddProject, input),
		removeProject: (input) =>
			ipcRenderer.invoke(CHANNELS.chatsRemoveProject, input),
		setProjectY2: (input) =>
			ipcRenderer.invoke(CHANNELS.chatsSetProjectY2, input),
		superAgent: (change) =>
			ipcRenderer.invoke(CHANNELS.chatsSuperAgent, change),
		send: (input) => ipcRenderer.invoke(CHANNELS.chatsSend, input),
		queued: (input) => ipcRenderer.invoke(CHANNELS.chatsQueued, input),
		stop: (input) => ipcRenderer.invoke(CHANNELS.chatsStop, input),
		wakes: (input) => ipcRenderer.invoke(CHANNELS.chatsWakes, input),
		ready: (input) => ipcRenderer.invoke(CHANNELS.chatsReady, input),
		state: () => ipcRenderer.invoke(CHANNELS.chatsState),
		onState: (listener) => {
			const forward = (_event: unknown, value: unknown) => {
				if (value && typeof value === "object") listener(value as never);
			};
			ipcRenderer.on(CHANNELS.chatsState, forward);
			return () => {
				ipcRenderer.removeListener(CHANNELS.chatsState, forward);
			};
		},
	};
	const updates: NonNullable<DesktopBridge["updates"]> = {
		state: () => ipcRenderer.invoke(CHANNELS.updateState),
		onState: (listener) => {
			const forward = (_event: unknown, value: unknown) => {
				if (value && typeof value === "object") listener(value as never);
			};
			ipcRenderer.on(CHANNELS.updateEvent, forward);
			return () => {
				ipcRenderer.removeListener(CHANNELS.updateEvent, forward);
			};
		},
		install: () => ipcRenderer.send(CHANNELS.updateInstall),
		check: () => ipcRenderer.send(CHANNELS.updateCheck),
		later: () => ipcRenderer.send(CHANNELS.updateLater),
		installWhenIdle: () => ipcRenderer.send(CHANNELS.updateInstallWhenIdle),
		cancelWait: () => ipcRenderer.send(CHANNELS.updateCancelWait),
		setChannel: (channel) =>
			ipcRenderer.invoke(CHANNELS.updateSetChannel, channel),
	};
	const mods: NonNullable<DesktopBridge["mods"]> = {
		read: () => ipcRenderer.invoke(CHANNELS.modsRead),
		onChanged: (listener) => {
			const forward = (_event: unknown, value: unknown) => {
				if (value && typeof value === "object") listener(value as never);
			};
			ipcRenderer.on(CHANNELS.modsChanged, forward);
			return () => {
				ipcRenderer.removeListener(CHANNELS.modsChanged, forward);
			};
		},
		onReview: (listener) => {
			const forward = (_event: unknown, value: unknown) => {
				if (value && typeof value === "object") listener(value as never);
			};
			ipcRenderer.on(CHANNELS.modsReview, forward);
			return () => {
				ipcRenderer.removeListener(CHANNELS.modsReview, forward);
			};
		},
		prepareCustomize: () => ipcRenderer.invoke(CHANNELS.modsPrepareCustomize),
		undo: () => ipcRenderer.invoke(CHANNELS.modsUndo),
		history: (path) => ipcRenderer.invoke(CHANNELS.modsHistory, { path }),
		restore: (path, hash) =>
			ipcRenderer.invoke(CHANNELS.modsRestore, { path, hash }),
		setSafeMode: (on) => ipcRenderer.invoke(CHANNELS.modsSetSafeMode, { on }),
		markGood: (folder) => ipcRenderer.invoke(CHANNELS.modsMarkGood, { folder }),
		crashed: (folder) => ipcRenderer.invoke(CHANNELS.modsCrashed, { folder }),
		setModOn: (folder, on) =>
			ipcRenderer.invoke(CHANNELS.modsSetOn, { folder, on }),
		reset: (folder) => ipcRenderer.invoke(CHANNELS.modsReset, { folder }),
		remove: (folder) => ipcRenderer.invoke(CHANNELS.modsRemove, { folder }),
		add: (folder, files) =>
			ipcRenderer.invoke(CHANNELS.modsAdd, { folder, files }),
		previewInstall: (address) =>
			ipcRenderer.invoke(CHANNELS.modsPreviewInstall, { address }),
		confirmInstall: (token) =>
			ipcRenderer.invoke(CHANNELS.modsConfirmInstall, { token }),
		cancelInstall: (token) =>
			ipcRenderer.invoke(CHANNELS.modsCancelInstall, { token }),
		fetch: (folder, request) =>
			ipcRenderer.invoke(CHANNELS.modsFetch, { folder, request }),
		dataGet: (plugin, key) =>
			ipcRenderer.invoke(CHANNELS.modsDataGet, { plugin, key }),
		dataCall: (plugin, name, args) =>
			ipcRenderer.invoke(CHANNELS.modsDataCall, { plugin, name, args }),
		onData: (listener) => {
			const forward = (_event: unknown, value: unknown) => {
				if (value && typeof value === "object") listener(value as never);
			};
			ipcRenderer.on(CHANNELS.modsData, forward);
			return () => {
				ipcRenderer.removeListener(CHANNELS.modsData, forward);
			};
		},
		answerPluginApproval: (id, answer) =>
			ipcRenderer.invoke(CHANNELS.modsPluginApprovalAnswer, { id, answer }),
		setAutoApprovePlugins: (on) =>
			ipcRenderer.invoke(CHANNELS.modsSetAutoApprovePlugins, { on }),
		setAllowPlugins: (on) =>
			ipcRenderer.invoke(CHANNELS.pluginsSetAllowed, { on }),
		trustPlugin: (folder, on) =>
			ipcRenderer.invoke(CHANNELS.pluginsTrust, { folder, on }),
	};
	// Safe mode's shortcut, whatever a customization did to the page: this
	// listener lives outside the page's world, on the window, before the page's
	// own handlers. A real key press is taken by the main process first
	// (before-input-event), so this runs only for presses it did not see.
	window.addEventListener?.(
		"keydown",
		(event) => {
			if (
				!isSafeModeShortcut(
					{
						type: "keyDown",
						code: event.code,
						key: event.key,
						control: event.ctrlKey,
						meta: event.metaKey,
						alt: event.altKey,
						shift: event.shiftKey,
						isAutoRepeat: event.repeat,
					},
					process.platform,
				)
			)
				return;
			event.preventDefault();
			event.stopImmediatePropagation();
			void ipcRenderer.invoke(CHANNELS.modsSafeModeShortcut);
		},
		true,
	);
	contextBridge.exposeInMainWorld("ytimesyDesktop", {
		...bridge,
		mods,
		updates,
		local,
		browser,
		// Computer use is a Mac feature: the page never sees it elsewhere (a driven
		// run's stand-in helper, which only an unpackaged main process honours, aside).
		...(process.platform === "darwin" ||
		process.argv.includes(`--${PRELOAD_ARGUMENT.devComputer}`)
			? { computer }
			: {}),
		terminal,
		chats,
		// The page's own problems (a render error, a blank chat), for the app's diagnostics.
		diagnostics: {
			report: (report: unknown) =>
				ipcRenderer.send(CHANNELS.diagnosticsReport, report),
		},
	});
}
