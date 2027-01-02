/**
 * The ytimesy desktop app: the ytimesy web app in its own window (the same
 * pages, so cloud chats work exactly as on the web), plus what only an app on
 * the user's computer can do, through `window.ytimesyDesktop`: list the
 * coding-agent sessions on this computer and continue one in the cloud.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import {
	app,
	BrowserWindow,
	clipboard,
	crashReporter,
	dialog,
	ipcMain,
	Menu,
	type MenuItemConstructorOptions,
	Notification,
	nativeImage,
	autoUpdater as nativeUpdater,
	powerMonitor,
	screen,
	session,
	shell,
	systemPreferences,
	Tray,
	utilityProcess,
	type WebContents,
} from "electron";
import { type AppUpdater, autoUpdater } from "electron-updater";
import type { DesktopEventName } from "../../../src/domain/analytics.ts";
import { APP_CUSTOMIZE_TOOL } from "../../../src/domain/app-customize.ts";
import {
	DESKTOP_USER_AGENT_PRODUCT,
	type HandoffRequest,
} from "../../../src/domain/desktop-bridge.ts";
import { isDesktopSignInProvider } from "../../../src/domain/desktop-sign-in.ts";
import type { AppUpdateView } from "../../../src/domain/desktop-update.ts";
import { shownDesktopVersion } from "../../../src/domain/desktop-version.ts";
import { reconnectDelayMs } from "../../../src/domain/hub-link.ts";
import type { ReplyRenderer } from "../../../src/domain/mod-reply-blocks.ts";
import { SELF_CHECK_GLOBAL } from "../../../src/domain/mods-self-check.ts";
import {
	createReportLimiter,
	parseRendererReport,
} from "../../../src/domain/renderer-report.ts";
import {
	type BrowserController,
	createBrowserController,
} from "./browser/controller.ts";
import { registerBrowserIpc } from "./browser/ipc.ts";
import { handleWorkerBrowserMessage } from "./browser/link.ts";
import { browserToolsPath } from "./browser/tools.ts";
import {
	type BrowserSignInResult,
	exchangeRequest,
	isBrowserSignInStart,
	isSocialSignInPage,
	startBrowserSignIn,
} from "./browser-sign-in.ts";
import { CHANNELS, PRELOAD_ARGUMENT } from "./channels.ts";
import {
	type ComputerController,
	createComputerController,
} from "./computer/controller.ts";
import { startDevHelper } from "./computer/dev-helper.ts";
import { registerComputerIpc } from "./computer/ipc.ts";
import { handleWorkerComputerMessage } from "./computer/link.ts";
import { confirmComputerUse, confirmHandoff } from "./confirm.ts";
import { crashPlan } from "./crash-recovery.ts";
import {
	devAutoConfirm,
	devComputerAnswers,
	devComputerFake,
	devFakeUpdate,
	devHideWindow,
	devMockKeychain,
	devOpenExternal,
	devSessionCookie,
	devSoftwareGl,
	devVirtualDisplay,
	suppressNativeDialogs,
} from "./dev-hooks.ts";
import { diagnosticsText } from "./diagnostics.ts";
import {
	CHOICE_STORAGE_KEY,
	choiceAllowsReports,
	crashUploadAllowed,
	createDiagnosticsReporter,
	hasSavedChoice,
	logSummary,
	readSavedChoice,
	saveChoice,
} from "./diagnostics-reporter.ts";
import { holdFirstPage, loadFirstPage } from "./early-page";
import { openElectronPreviewPage } from "./html-preview/electron-page.ts";
import { createHtmlPreview } from "./html-preview/html-preview.ts";
import { startLocalChats, systemKeychain } from "./local/host.ts";
import { chatWorktreeToReveal } from "./local/reveal.ts";
import type { PluginToolOffer } from "./local/runner-worker.ts";
import type { WorkerJob, WorkerMessage } from "./local/worker.ts";
import { setLaunchAtLogin, startedHidden } from "./login-item.ts";
import { APP_CUSTOMIZE_OFFER } from "./mods/app-customize.ts";
import { lazyMods } from "./mods/mods-gate.ts";
import { type ModsService, startMods } from "./mods/mods-ipc.ts";
import { guardProbeHandlers } from "./mods/probe-ipc.ts";
import {
	createProbeHost,
	isProbeContents,
	isProbeWindow,
	openProbeWindow,
	PROBE_READY_MS,
} from "./mods/probe-window.ts";
import {
	isSafeModeShortcut,
	SAFE_MODE_ACCELERATOR,
	safeModeAfterCrash,
} from "./mods/safe-mode.ts";
import { electronSelfCheckPage } from "./mods/self-check-page.ts";
import { INSTALLED_APP, offerMove } from "./move-to-applications.ts";
import {
	allowedAppOrigin,
	appOriginFrom,
	classifyNavigation,
	deepLinkTarget,
	edgeAllowed,
} from "./navigation.ts";
import { createLinkOpener } from "./open-link.ts";
import {
	type Preferences,
	readPreferences,
	writePreferences,
} from "./preferences.ts";
import { fixShellPath } from "./shell-path.ts";
import { registerTerminalIpc } from "./terminal/ipc.ts";
import {
	createTerminalManager,
	type TerminalManager,
} from "./terminal/manager.ts";
import {
	watchBrowserRequests,
	writeBrowserHelper,
} from "./terminal/open-handoff.ts";
import { nodePtySpawn } from "./terminal/pty.ts";
import { terminalShell } from "./terminal/shell.ts";
import { quitQuestion, trayMenuTemplate } from "./tray.ts";
import { showIcon, whenChanged } from "./tray-icon.ts";
import {
	failingVersion,
	HEALTHY_AFTER_MS,
	recordHealthy,
	recordStart,
	releasePage,
} from "./update-health.ts";
import {
	DOWNLOAD_PAGE,
	manualCheckResult,
	startUpdates,
	type UpdateChannel,
	updateMenuLabel,
	updatesEnabled,
} from "./updates.ts";
import {
	type AppVersionInfo,
	aboutPanelOptions,
	BUILD_COMMIT,
	isDeveloperIdSignature,
	versionLine,
} from "./version-info.ts";
import { fetchVersionPolicy } from "./version-policy.ts";
import { createWindowDrag } from "./window-drag.ts";
import { watchWindowSeen } from "./window-seen.ts";
import {
	fitToWorkArea,
	keepOnScreen,
	readWindowState,
	visibleOn,
	type WindowState,
	writeWindowState,
} from "./window-state.ts";

const DEFAULT_APP_URL = "https://ytimesy.com";
const PROTOCOL = "ytimesy";

// The hidden probe window may make only the calls mods/probe-ipc.ts lists, whatever a handler checks.
guardProbeHandlers(
	ipcMain as unknown as Parameters<typeof guardProbeHandlers>[0],
	(sender) => isProbeContents(sender),
);

/** `--app-url=…`, then YTIMESY_APP_URL, then ytimesy.com. */
function configuredOrigin() {
	const flag = process.argv
		.find((value) => value.startsWith("--app-url="))
		?.slice("--app-url=".length);
	for (const candidate of [flag, process.env.YTIMESY_APP_URL]) {
		const origin = appOriginFrom(candidate);
		// A shipped app shows only ytimesy (or a server on this computer).
		if (origin && allowedAppOrigin(origin, app.isPackaged)) return origin;
	}
	return DEFAULT_APP_URL;
}

const APP_ORIGIN = configuredOrigin();
const APP_VERSION = app.getVersion();
const USER_DATA = app.getPath("userData");
let preferences: Preferences = readPreferences(USER_DATA);
function setPreferences(change: Partial<Preferences>) {
	preferences = writePreferences(USER_DATA, change);
	refreshChrome();
}
/** Started by the login item: the tray only, until the person opens a window. */
const HIDDEN_START = startedHidden(
	process.argv,
	process.platform === "darwin" &&
		preferences.launchAtLogin &&
		app.getLoginItemSettings().wasOpenedAtLogin,
);
/**
 * The first window opens on its loading screen while the app is still starting;
 * a page is loaded only once everything it can call is there (openPages).
 */
let pagesOpen = false;
let openPages: (first: string) => void = () => {};
const firstPage = new Promise<string>((resolve) => {
	openPages = (first) => {
		pagesOpen = true;
		resolve(first);
	};
});

/** The person chose Quit (or an update installs): windows close for real. */
let quitting = false;

// ---- one app, many windows -------------------------------------------------

// A hidden driven run never draws a native box on the owner's screen (dev-hooks.ts).
suppressNativeDialogs(dialog as unknown as Record<string, unknown>, {
	packaged: app.isPackaged,
	env: process.env,
});

// Development only: no macOS Keychain prompts (dev-hooks.ts).
if (devMockKeychain({ packaged: app.isPackaged, env: process.env }))
	app.commandLine.appendSwitch("use-mock-keychain");
// Development only: WebGL without a GPU (a Linux runner under xvfb), see dev-hooks.ts.
// Chromium refuses WebGL to a site after its graphics process crashed a few
// times, until the app restarts: a mod's scene would stay blank all day.
app.disableDomainBlockingFor3DAPIs();
if (devSoftwareGl({ packaged: app.isPackaged, env: process.env })) {
	app.commandLine.appendSwitch("use-gl", "angle");
	app.commandLine.appendSwitch("use-angle", "swiftshader");
	app.commandLine.appendSwitch("enable-unsafe-swiftshader");
	app.commandLine.appendSwitch("ignore-gpu-blocklist");
}
// Windows: notifications, the taskbar's grouping and the start menu shortcut
// are keyed by this id, which must be electron-builder's appId.
if (process.platform === "win32") app.setAppUserModelId("com.ytimesy.desktop");
if (!app.requestSingleInstanceLock()) app.quit();

if (process.defaultApp && process.argv[1])
	app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [
		path.resolve(process.argv[1]),
	]);
else app.setAsDefaultProtocolClient(PROTOCOL);

function openDeepLink(link: string) {
	// Still starting: the first window opens on it (whenReady, below).
	if (!pagesOpen) {
		pendingLink = link;
		return;
	}
	const target = deepLinkTarget(link, APP_ORIGIN);
	if (!target) return;
	const window = userWindows()[0];
	if (window) {
		void window.loadURL(target);
		focus(window);
	} else createWindow(target);
}

function focus(window: BrowserWindow) {
	if (hiddenRun()) return;
	if (window.isMinimized()) window.restore();
	window.show();
	window.focus();
}

app.on("second-instance", (_event, argv) => {
	const link = argv.find((value) => value.startsWith(`${PROTOCOL}:`));
	if (link) return openDeepLink(link);
	showWindow();
});

// macOS hands links over before or after the app is ready.
let pendingLink: string | null = null;
app.on("open-url", (event, link) => {
	event.preventDefault();
	if (app.isReady()) openDeepLink(link);
	else pendingLink = link;
});

// ---- crash and error diagnostics (docs/diagnostics.md) -----------------------

/**
 * The person's "Share anonymous usage stats" choice, as the app page keeps it
 * (localStorage). Main cannot read the page's storage before a page loads, so
 * the last value seen is saved in the data folder; no choice counts as off.
 */
let sharingAllowed = readSavedChoice(USER_DATA);
const reporter = createDiagnosticsReporter({
	dir: USER_DATA,
	appVersion: `desktop-${APP_VERSION}`,
	platform: process.platform,
	osRelease: os.release(),
	arch: process.arch,
	origin: APP_ORIGIN,
	consent: () => sharingAllowed,
});

/** A page that throws in a loop cannot fill the local log or the queue. */
const rendererReportAllowed = createReportLimiter();

let crashReporterStarted = false;

function applyChoice(allowed: boolean) {
	// The first run has no saved choice: the crash reporter waits for the first
	// page, so its upload setting follows the person's choice from the start.
	if (!crashReporterStarted && !hasSavedChoice(USER_DATA)) {
		sharingAllowed = allowed;
		saveChoice(USER_DATA, allowed);
		void startCrashReporter();
		return;
	}
	if (allowed === sharingAllowed) return;
	sharingAllowed = allowed;
	saveChoice(USER_DATA, allowed);
	// A token for the next launch's crash upload URL (this launch's is fixed).
	if (allowed) void reporter.token();
	// Native crash dumps follow the same choice.
	try {
		crashReporter.setUploadToServer(allowed);
	} catch {
		// The crash reporter is not running (no token yet): nothing to switch.
	}
	// Sends what is queued when it is on; drops what is queued when it is off.
	void reporter.flush();
}

/** Reads the choice from an app page (our own origin only); runs again every 30 s. */
async function readChoiceFrom(contents: WebContents) {
	if (contents.isDestroyed() || appOriginFrom(contents.getURL()) !== APP_ORIGIN)
		return;
	try {
		const value = await contents.executeJavaScript(
			`(() => { try { return localStorage.getItem(${JSON.stringify(CHOICE_STORAGE_KEY)}); } catch { return null; } })()`,
		);
		applyChoice(choiceAllowsReports(value));
	} catch {
		// The page is going away: keep the last known choice.
	}
}

/** Main-process errors, native child-process exits and the crash reporter's own dumps. */
function startDiagnostics() {
	process.on("uncaughtExceptionMonitor", (error) => {
		reporter.record("desktop-main", { type: "error", error });
	});
	process.on("unhandledRejection", (reason) => {
		console.error("Unhandled rejection in the main process.", reason);
		reporter.record("desktop-main", { type: "error", error: reason });
	});
	app.on("child-process-gone", (_event, details) => {
		if (details.reason === "clean-exit") return;
		reporter.record("desktop-main", {
			type: "child-process-gone",
			reason: details.reason,
			exitCode: details.exitCode,
			processType: details.type,
		});
	});
}

/**
 * Electron's crash reporter writes native minidumps to the data folder always
 * (they stay on this computer) and uploads them to our Worker only while the
 * choice allows it. The upload URL carries the install id and this month's
 * token; with no token yet (first run, or a new month) one is asked for, and
 * only when sharing is on.
 */
async function startCrashReporter(atLaunch = false) {
	if (crashReporterStarted) return;
	crashReporterStarted = true;
	try {
		let token = reporter.cachedToken();
		if (!token && sharingAllowed) {
			// A start never waits for the server: this launch keeps its dumps here,
			// and the token is there for the next one.
			if (atLaunch) void reporter.token();
			else token = await reporter.token();
		}
		const query = new URLSearchParams({
			install: reporter.installId(),
			v: `desktop-${APP_VERSION}`,
			surface: "desktop-main",
			...(token ? { token } : {}),
		});
		crashReporter.start({
			productName: "ytimesy",
			companyName: "ytimesy",
			submitURL: `${APP_ORIGIN}/api/diagnostics/minidump?${query}`,
			uploadToServer: crashUploadAllowed(sharingAllowed, token),
			compress: true,
			ignoreSystemCrashHandler: false,
			rateLimit: true,
			// No extra fields: nothing about the person or the computer rides along.
			extra: {},
		});
	} catch (error) {
		reporter.record("desktop-main", { type: "error", error });
	}
}

// ---- what the app reports ---------------------------------------------------

/**
 * Events the app itself saw, kept until an app page listens (onAppEvent) and
 * then handed to it: the page sends them to analytics under the user's
 * consent. The app has no tracker of its own. Bounded, oldest dropped.
 */
const pendingAppEvents: { name: DesktopEventName; errorClass?: string }[] = [];
/** The same names, kept for diagnostics (no content: names only). */
const recentAppEvents: DesktopEventName[] = [];
/** App pages listening now (onAppEvent): they get each event as it happens. */
const appEventListeners = new Set<WebContents>();
function reportAppEvent(name: DesktopEventName, errorClass?: string) {
	const live = [...appEventListeners].filter(
		(contents) =>
			!contents.isDestroyed() &&
			appOriginFrom(contents.getURL()) === APP_ORIGIN,
	);
	for (const contents of live)
		contents.send(CHANNELS.appEvent, name, errorClass);
	if (live.length === 0) {
		pendingAppEvents.push({ name, errorClass });
		if (pendingAppEvents.length > 50) pendingAppEvents.shift();
	}
	recentAppEvents.push(name);
	if (recentAppEvents.length > 20) recentAppEvents.shift();
	// A failed update is also a diagnostics event (class and version only).
	if (name === "update_failed")
		reporter.record("desktop-main", {
			type: "update-failed",
			errorClass: errorClass ?? "UpdateFailedError",
		});
}

// ---- the window ------------------------------------------------------------

/**
 * The page shown when ytimesy cannot be reached. It tries again by itself on
 * the web app's own reconnect schedule (hub-link.ts: 1, 2, 4 … 30 s with
 * jitter), at once when the computer comes back online, or on Try again.
 */
function offlinePage(target: string, attempt: number) {
	// pathToFileURL: a plain `file://` + path breaks on Windows drive letters.
	const url = pathToFileURL(path.join(__dirname, "offline.html"));
	url.searchParams.set("target", target);
	url.searchParams.set("retryMs", String(reconnectDelayMs(attempt, true)));
	return url.toString();
}

/** Recent renderer exits (reason and code only), for the crash dialog and diagnostics. */
const crashes: { at: number; reason: string; exitCode: number }[] = [];

function diagnostics() {
	return diagnosticsText({
		// The version and the commit it was built from (Help > Diagnostics).
		appVersion: `${APP_VERSION} (${BUILD_COMMIT})`,
		versions: process.versions,
		platform: process.platform,
		osRelease: os.release(),
		arch: process.arch,
		locale: app.getLocale(),
		packaged: app.isPackaged,
		uptimeSeconds: process.uptime(),
		updateChannel: preferences.updateChannel,
		updateState: updates?.state().kind ?? "off",
		local: local?.state() ?? null,
		events: recentAppEvents,
		crashes,
		keychain: systemKeychain(),
		...(mods ? { mods: modsLine() } : {}),
	});
}

/** "Mods on: N" for Help and diagnostics (0 in safe mode). */
function modsLine() {
	const safeMode = mods?.safeMode().on ?? false;
	return {
		on: safeMode ? 0 : (mods?.count() ?? 0),
		safeMode,
		...(mods ? { customize: mods.customizeStats() } : {}),
	};
}

function copyDiagnostics() {
	clipboard.writeText(diagnostics());
	notify(
		"Diagnostics copied",
		"Paste them into your message to ytimesy support.",
	);
}

/** Help > Diagnostics > Local store check: counts and OK or mismatch only, never chat content. */
async function showLocalStoreCheck() {
	const detail = local
		? await local.checkLocalStore()
		: "Local chats are not running.";
	void dialog.showMessageBox({
		type: "info",
		title: "ytimesy",
		message: "Local store check",
		detail,
		buttons: ["OK"],
	});
}

async function saveDiagnostics() {
	const window = current();
	const options = {
		title: "Save diagnostics",
		defaultPath: path.join(app.getPath("downloads"), "ytimesy-diagnostics.txt"),
	};
	const picked = await (window
		? dialog.showSaveDialog(window, options)
		: dialog.showSaveDialog(options));
	if (picked.canceled || !picked.filePath) return;
	fs.writeFileSync(picked.filePath, diagnostics());
}

/**
 * Help > Diagnostics: the recent problems this app recorded on this computer
 * (class, version, time; never content) and a way to save the log to a file
 * the person picks. The log is written whatever the sharing choice is.
 */
async function showDiagnostics() {
	const window = current();
	const options = {
		type: "info" as const,
		message: "Diagnostics",
		detail: `${
			sharingAllowed
				? "Crash and error reports are shared (anonymous usage stats are on)."
				: "Crash and error reports stay on this computer (anonymous usage stats are off)."
		}\n\nRecent problems recorded here:\n${logSummary(reporter.log())}`,
		buttons: ["Save Log…", "Close"],
		defaultId: 1,
		cancelId: 1,
		noLink: true,
	};
	const { response } = await (window
		? dialog.showMessageBox(window, options)
		: dialog.showMessageBox(options));
	if (response !== 0) return;
	const save = {
		title: "Save diagnostics log",
		defaultPath: path.join(
			app.getPath("downloads"),
			"ytimesy-diagnostics-log.json",
		),
	};
	const picked = await (window
		? dialog.showSaveDialog(window, save)
		: dialog.showSaveDialog(save));
	if (picked.canceled || !picked.filePath) return;
	fs.writeFileSync(picked.filePath, reporter.logText());
}

/** A small system notification from the app itself (not a page's). */
function notify(title: string, body: string) {
	if (!Notification.isSupported()) return;
	new Notification({ title, body, silent: true }).show();
}

/** A page that keeps crashing: a calm question instead of a reload loop (crash-recovery.ts). */
async function pageCrashed(
	window: BrowserWindow,
	reason: string,
	exitCode: number,
) {
	const now = Date.now();
	crashes.push({ at: now, reason, exitCode });
	if (crashes.length > 20) crashes.shift();
	// A repeat crash with customizations on: turn them off and reload (safe-mode.ts).
	if (
		mods &&
		safeModeAfterCrash(crashes, now, {
			safeMode: mods.safeMode(),
			customizations: mods.count(),
		})
	) {
		mods.setSafeMode(true, "crashes");
		if (!window.isDestroyed()) window.webContents.reload();
		return;
	}
	const plan = crashPlan(crashes, now);
	if (plan.action === "reload") {
		window.webContents.reload();
		return;
	}
	const { response } = await dialog.showMessageBox(window, {
		type: "warning",
		message: plan.message,
		detail: plan.detail,
		// After a memory crash reloading the same page would only repeat it.
		buttons: plan.memory
			? ["Open Home", "Reload This Page", "Copy Diagnostics", "Quit"]
			: ["Reload", "Open Home", "Copy Diagnostics", "Quit"],
		defaultId: 0,
		cancelId: 0,
		noLink: true,
	});
	const choice = plan.memory
		? (["home", "reload", "copy", "quit"] as const)[response]
		: (["reload", "home", "copy", "quit"] as const)[response];
	if (choice === "quit") return app.quit();
	if (choice === "copy") copyDiagnostics();
	if (window.isDestroyed()) return;
	if (choice === "home") void window.loadURL(APP_ORIGIN);
	else window.webContents.reload();
}

// ---- GitHub and Google sign-in in the browser (browser-sign-in.ts) ----------

function signInWaitPage(input: {
	readonly provider: string;
	readonly start?: string;
	readonly error?: string;
}) {
	const url = pathToFileURL(path.join(__dirname, "sign-in-wait.html"));
	url.searchParams.set("provider", input.provider);
	url.searchParams.set("back", APP_ORIGIN);
	if (input.start) url.searchParams.set("start", input.start);
	if (input.error) url.searchParams.set("error", input.error);
	return url.toString();
}

const onSignInWaitPage = (window: BrowserWindow) =>
	window.webContents.getURL().includes("sign-in-wait.html");

let pendingSignIn: { cancel(): void } | null = null;

/** The window's sign-in page started GitHub's or Google's: finish it in the browser. */
async function signInWithBrowser(
	window: BrowserWindow,
	provider: "github" | "google",
	returnTo: string,
) {
	pendingSignIn?.cancel();
	const settle = (result: BrowserSignInResult) => {
		if (window.isDestroyed()) return;
		if (result.kind === "code") {
			const exchange = exchangeRequest(APP_ORIGIN, result);
			void window.loadURL(exchange.url, {
				extraHeaders: exchange.extraHeaders,
			});
			focus(window);
			return;
		}
		// Replaced by a newer sign-in, or the person already went elsewhere.
		if (result.reason === "cancelled" || !onSignInWaitPage(window)) return;
		void window.loadURL(signInWaitPage({ provider, error: result.reason }));
		focus(window);
	};
	try {
		const started = await startBrowserSignIn({
			appOrigin: APP_ORIGIN,
			provider,
			returnTo,
			openExternal: (url) => shell.openExternal(url),
			onResult: settle,
		});
		pendingSignIn = started;
		void window.loadURL(signInWaitPage({ provider, start: started.startUrl }));
	} catch {
		void window.loadURL(signInWaitPage({ provider, error: "unavailable" }));
	}
}

function rememberState(window: BrowserWindow) {
	const save = () => {
		if (window.isDestroyed()) return;
		const bounds = window.getNormalBounds();
		const state: WindowState = {
			x: bounds.x,
			y: bounds.y,
			width: bounds.width,
			height: bounds.height,
			maximized: window.isMaximized(),
		};
		writeWindowState(app.getPath("userData"), state);
	};
	window.on("close", save);
}

/** Puts a window back where its title bar can be grabbed (keepOnScreen). */
function keepWindowOnScreen(window: BrowserWindow) {
	if (
		window.isDestroyed() ||
		window.isMaximized() ||
		window.isFullScreen() ||
		window.isMinimized()
	)
		return;
	const next = keepOnScreen(
		window.getBounds(),
		screen.getAllDisplays().map((display) => display.workArea),
	);
	if (next) window.setBounds(next);
}

/** After the displays change, and after any resize or move settles. */
function guardWindowPlacement(window: BrowserWindow) {
	let timer: NodeJS.Timeout | undefined;
	// Settled, not during a drag: the person may pass over an edge on purpose.
	const later = () => {
		clearTimeout(timer);
		timer = setTimeout(() => keepWindowOnScreen(window), 400);
	};
	window.on("resize", later);
	// "move", not "moved": "moved" fires only on macOS and Windows.
	window.on("move", later);
	window.on("closed", () => clearTimeout(timer));
}

/** Closing the last window keeps the app in the tray (local chats keep running). */
function hidesOnClose() {
	return (
		process.platform !== "darwin" &&
		!quitting &&
		tray !== null &&
		preferences.keepRunningInTray &&
		Boolean(local?.state().paired) &&
		userWindows().filter((window) => window.isVisible()).length <= 1
	);
}

/** A finished or waiting chat while the window is away: the Dock badge or the taskbar. */
function markAttention(window: BrowserWindow, title: string) {
	// The web app's unseen mark (turn-finish-alerts.ts: "● ").
	const unseen = title.startsWith("● ");
	if (unseen && window.isFocused()) return;
	if (process.platform === "darwin") app.dock?.setBadge(unseen ? "•" : "");
	else window.flashFrame(unseen);
}

/** Whether the window holds a ytimesy session (Better Auth's session cookie). */
async function signedIn() {
	const cookies = await session.defaultSession.cookies
		.get({ url: APP_ORIGIN })
		.catch(() => []);
	return cookies.some((cookie) => cookie.name.endsWith("session_token"));
}

/** After signing in the first time: remembered, so it never prompts again. */
async function maybeFirstRun(window: BrowserWindow) {
	if (preferences.firstRunDone || local?.state().paired) return;
	if (!(await signedIn()) || window.isDestroyed()) return;
	let url: URL;
	try {
		url = new URL(window.webContents.getURL());
	} catch {
		return;
	}
	if (url.origin !== APP_ORIGIN) return;
	// Only on the plain home page: never instead of a page the person was
	// going to (a sign-in's return path, a link), nor during onboarding.
	if (url.pathname !== "/" || url.search) return;
	// Once is enough: the composer's "Where it runs" says what is missing, and
	// File › This Computer… opens the setup. Nothing opens over the privacy step.
	setPreferences({ firstRunDone: true });
}

/** The hidden-window development hook (dev-hooks.ts; never in a packaged build): no window is shown and nothing takes focus. */
function hiddenRun() {
	return devHideWindow({ packaged: app.isPackaged, env: process.env });
}

/** The person's windows: the hidden probe window (mods/probe-window.ts) is never one of them. */
function userWindows() {
	return BrowserWindow.getAllWindows().filter(
		(window) => !isProbeWindow(window),
	);
}

/** `target` null: the page the app was started for (firstPage). */
function createWindow(target: string | null = APP_ORIGIN, show = true) {
	if (
		hiddenRun() &&
		!devVirtualDisplay({ packaged: app.isPackaged, env: process.env })
	)
		show = false;
	const saved = readWindowState(app.getPath("userData"));
	const placed = visibleOn(
		saved,
		screen.getAllDisplays().map((display) => display.workArea),
	);
	// A second window opens beside the first, not on top of it.
	const others = userWindows().length;
	const area = (
		placed && saved.x !== undefined && saved.y !== undefined
			? screen.getDisplayNearestPoint({ x: saved.x, y: saved.y })
			: screen.getPrimaryDisplay()
	).workArea;
	const size = fitToWorkArea(saved, area);
	const window = new BrowserWindow({
		width: size.width,
		height: size.height,
		...(placed && !others ? { x: saved.x, y: saved.y } : { center: true }),
		minWidth: 480,
		minHeight: 400,
		title: "ytimesy",
		// macOS: the traffic lights float over a translucent sidebar (the web
		// app's html[data-desktop-platform="darwin"] styles), no title-bar strip.
		...(process.platform === "darwin"
			? {
					titleBarStyle: "hiddenInset" as const,
					trafficLightPosition: { x: 16, y: 16 },
					vibrancy: "sidebar" as const,
					visualEffectState: "active" as const,
					transparent: true,
					backgroundColor: "#00000000",
				}
			: { backgroundColor: "#0a0a0a" }),
		show: false,
		autoHideMenuBar: process.platform !== "darwin",
		webPreferences: {
			preload: path.join(__dirname, "preload.cjs"),
			contextIsolation: true,
			sandbox: true,
			nodeIntegration: false,
			webSecurity: true,
			spellcheck: true,
			// A chat runs for hours while its window is behind others or
			// minimised. Chromium's background throttling would hold its timers
			// to one wake-up a minute (measured: 155 of 420 one-second timers
			// in 7 hidden minutes), so pings, reconnects and progress stall and
			// the live connection is dropped. window-lint.test.ts keeps it off.
			backgroundThrottling: false,
			additionalArguments: [
				`--${PRELOAD_ARGUMENT.appOrigin}=${APP_ORIGIN}`,
				`--${PRELOAD_ARGUMENT.appVersion}=${APP_VERSION}`,
				...(devComputerFake({ packaged: app.isPackaged, env: process.env })
					? [`--${PRELOAD_ARGUMENT.devComputer}`]
					: []),
			],
		},
	});
	if (saved.maximized && !others && show) window.maximize();
	window.once("ready-to-show", () => {
		if (show) window.show();
	});
	rememberState(window);
	guardWindowPlacement(window);
	// A driven run's window is never on screen, yet stands for one that is.
	watchWindowSeen(window, show || hiddenRun(), (seen) => {
		if (!window.isDestroyed()) {
			browser?.windowSeen(window, seen);
			window.webContents.send(CHANNELS.windowSeen, seen);
		}
	});
	window.on("close", (event) => {
		if (!hidesOnClose()) return;
		event.preventDefault();
		window.hide();
		if (!preferences.trayNoticeShown) {
			setPreferences({ trayNoticeShown: true });
			notify(
				"ytimesy is still running",
				"Local chats keep working on this computer. Open ytimesy from the tray icon, or quit it there.",
			);
		}
	});
	// Unsaved edits in the page hold the window open: an update asks about them
	// instead of staying on "Updating…".
	window.webContents.on("will-prevent-unload", (event) => {
		if (updates?.state().kind !== "installing") return;
		const answer = dialog.showMessageBoxSync(window, {
			type: "warning",
			message: "A file has unsaved changes.",
			detail: "Updating now loses them.",
			buttons: ["Keep Editing", "Update Anyway"],
			defaultId: 0,
			cancelId: 0,
			noLink: true,
		});
		if (answer === 1) event.preventDefault();
		else updates.installStopped();
	});
	// Safe mode stays one key press away whatever a customization did to the
	// page: the main process reads the keys before the page does.
	window.webContents.on("before-input-event", (event, input) => {
		if (!mods || !isSafeModeShortcut(input, process.platform)) return;
		event.preventDefault();
		mods.setSafeMode(!mods.safeMode().on, "shortcut");
		refreshChrome();
	});
	window.on("focus", () => markAttention(window, ""));
	window.webContents.on("page-title-updated", (_event, title) =>
		markAttention(window, title),
	);
	// The main frame failed to load (offline, DNS, server down): say so, and
	// retry on the web app's schedule.
	let failedLoads = 0;
	window.webContents.on(
		"did-fail-load",
		(_event, code, _description, url, isMainFrame) => {
			// -3 is an aborted load (a new navigation replaced it).
			if (!isMainFrame || code === -3) return;
			if (url.startsWith("file:")) return;
			reportAppEvent("offline_shown");
			void window.loadURL(offlinePage(url || APP_ORIGIN, failedLoads++));
		},
	);
	window.webContents.on("did-finish-load", () => {
		if (window.webContents.getURL().startsWith(APP_ORIGIN)) {
			failedLoads = 0;
			void maybeFirstRun(window);
		}
	});
	window.webContents.on(
		"did-navigate-in-page",
		() => void maybeFirstRun(window),
	);
	// The built-in browser's page lies above this one and outlives it: a page
	// that is replaced or crashed cannot hide it any more.
	window.webContents.on("did-navigate", () => browser?.hideIn(window));
	window.webContents.on("render-process-gone", () => browser?.hideIn(window));
	// A crashed page (out of memory, a renderer bug) comes back on its own;
	// one that keeps crashing asks first (pageCrashed).
	// The usage choice is read from the page once it has loaded, and again in
	// the page's own navigation, so a change in Settings takes effect soon.
	window.webContents.on("did-finish-load", () => {
		void readChoiceFrom(window.webContents);
	});
	window.webContents.on("render-process-gone", (_event, details) => {
		if (details.reason === "clean-exit") return;
		reportAppEvent("page_crashed");
		reporter.record("desktop-renderer", {
			type: "crash",
			reason: details.reason,
			exitCode: details.exitCode,
			processType: "renderer",
		});
		if (!window.isDestroyed())
			void pageCrashed(window, details.reason, details.exitCode);
	});
	// The window opens at once on a branded loading screen, never blank, and
	// the app replaces it when it has loaded. At a start the page is asked for
	// right behind it, not after everything else has started (early-page.ts).
	void window
		.loadURL(pathToFileURL(path.join(__dirname, "loading.html")).toString())
		.catch(() => undefined)
		.then(() =>
			loadFirstPage({
				origin: APP_ORIGIN,
				target,
				started: () => pagesOpen,
				first: firstPage,
				load: (url) => {
					// A load that fails or is replaced is did-fail-load's to handle.
					if (!window.isDestroyed()) window.loadURL(url).catch(() => undefined);
				},
			}),
		);
	return window;
}

/** The built-in browser (browser/controller.ts), made when the app is ready. */
let browser: BrowserController | null = null;
/** Opt-in computer use on a Mac (computer/controller.ts), made when the app is ready. */
let computer: ComputerController | null = null;

/** Written to a file instead of opened in a driven run (dev-hooks.ts); undefined in an installed app. */
const devOpenAddress = devOpenExternal({
	packaged: app.isPackaged,
	env: process.env,
});

/**
 * Every clicked link reaches the browser here: a hand-off the system refuses,
 * or a link the app will not open, is shown on the page with Copy and Open
 * (never dropped silently).
 */
const links = createLinkOpener({
	appOrigin: APP_ORIGIN,
	openExternal: (url) =>
		devOpenAddress ? devOpenAddress(url) : shell.openExternal(url),
	onFailure: (failure) => {
		for (const contents of appEventListeners)
			if (
				!contents.isDestroyed() &&
				appOriginFrom(contents.getURL()) === APP_ORIGIN
			)
				contents.send(CHANNELS.linkFailed, failure);
	},
});

/** Links and new windows, for every page this app shows. */
function guardContents(contents: WebContents) {
	// The built-in browser's pages follow the browser's own rules (browser/security.ts), not the app's.
	if (browser?.isBrowserContents(contents)) return;
	/** Social sign-in never runs in the window (browser-sign-in.ts); true when handled. */
	const toBrowser = (url: string) => {
		if (isBrowserSignInStart(url, APP_ORIGIN)) {
			void shell.openExternal(url);
			return true;
		}
		if (!isSocialSignInPage(url, contents.getURL(), APP_ORIGIN)) return false;
		// Back to the welcome screen, which signs in through the browser.
		const window = BrowserWindow.fromWebContents(contents);
		if (window) void window.loadURL(APP_ORIGIN);
		return true;
	};
	contents.on("will-navigate", (event, url) => {
		if (toBrowser(url)) return event.preventDefault();
		// Cancel or Try again on the sign-in wait page: that sign-in is over, so
		// a late browser redirect cannot sign the window in afterwards.
		if (contents.getURL().includes("sign-in-wait.html")) {
			pendingSignIn?.cancel();
			pendingSignIn = null;
		}
		const kind = classifyNavigation(url, APP_ORIGIN);
		if (kind === "app" || kind === "sign-in") return;
		// The offline page's Retry goes to the app (classified "app" above).
		event.preventDefault();
		void links.open(url);
	});
	// Redirects (sign-in back to the app) follow the same rule.
	contents.on("will-redirect", (event, url) => {
		if (toBrowser(url)) return event.preventDefault();
		const kind = classifyNavigation(url, APP_ORIGIN);
		if (kind === "app" || kind === "sign-in") return;
		event.preventDefault();
		void links.open(url);
	});
	contents.setWindowOpenHandler(({ url }) => {
		if (toBrowser(url)) return { action: "deny" };
		const kind = classifyNavigation(url, APP_ORIGIN);
		if (kind === "app") {
			createWindow(url);
			return { action: "deny" };
		}
		void links.open(url);
		return { action: "deny" };
	});
	contents.on("will-attach-webview", (event) => event.preventDefault());
}

app.on("web-contents-created", (_event, contents) => guardContents(contents));

/** Notifications, clipboard writes and fullscreen for ytimesy; nothing else, for nobody else. */
const ALLOWED_PERMISSIONS = new Set([
	"notifications",
	"clipboard-sanitized-write",
	"fullscreen",
]);

function allowPermission(
	permission: string,
	origin: string | undefined,
	media: readonly (string | undefined)[] = [],
) {
	return (
		origin !== undefined &&
		appOriginFrom(origin) === APP_ORIGIN &&
		(ALLOWED_PERMISSIONS.has(permission) ||
			(permission === "media" && isMicrophoneOnly(media)))
	);
}

/** Dictation in the message box: sound, never the camera. */
function isMicrophoneOnly(media: readonly (string | undefined)[]) {
	return media.length > 0 && media.every((type) => type === "audio");
}

// ---- the local bridge ------------------------------------------------------

/** Only the app's own pages may use the bridge (the preload checks too). */
function fromApp(event: {
	readonly sender: WebContents;
	readonly senderFrame?: { readonly url: string } | null;
}) {
	// A page of the built-in browser never counts, whatever address it shows.
	if (browser?.isBrowserContents(event.sender))
		throw new Error("Not available on this page.");
	const url = event.senderFrame?.url;
	if (!url || appOriginFrom(url) !== APP_ORIGIN)
		throw new Error("Not available on this page.");
}

/** macOS: the page's empty top bar moves and zooms the window (no CSS drag region). */
function registerWindowDrag() {
	if (process.platform !== "darwin") return;
	const drag = createWindowDrag({
		cursor: () => screen.getCursorScreenPoint(),
		doubleClickAction: () => {
			try {
				return (
					systemPreferences.getUserDefault(
						"AppleActionOnDoubleClick",
						"string",
					) || undefined
				);
			} catch {
				return undefined;
			}
		},
	});
	const windowOf = (event: Parameters<typeof fromApp>[0]) => {
		try {
			fromApp(event);
		} catch {
			return null;
		}
		return BrowserWindow.fromWebContents(event.sender);
	};
	ipcMain.on(CHANNELS.windowDragStart, (event) => {
		const window = windowOf(event);
		if (window) drag.start(window);
	});
	ipcMain.on(CHANNELS.windowDragEnd, (event) => {
		const window = windowOf(event);
		if (window) drag.end(window);
	});
	ipcMain.on(CHANNELS.windowZoom, (event) => {
		const window = windowOf(event);
		if (window) drag.doubleClick(window);
	});
}

function runWorker(job: WorkerJob, onProgress?: (line: string) => void) {
	return new Promise<unknown>((resolve, reject) => {
		const worker = new Worker(path.join(__dirname, "local-worker.cjs"), {
			workerData: job,
		});
		let settled = false;
		worker.on("message", (message: WorkerMessage) => {
			if (message.type === "progress") onProgress?.(message.line);
			else if (message.type === "result") {
				settled = true;
				resolve(message.result);
			} else {
				settled = true;
				reject(new Error(message.error));
			}
		});
		worker.on("error", (error) => {
			settled = true;
			reject(error);
		});
		worker.on("exit", (code) => {
			if (!settled)
				reject(new Error(`The local reader stopped (exit ${code}).`));
		});
	});
}

function validRequest(value: unknown): HandoffRequest {
	const request = value as HandoffRequest;
	if (
		typeof request?.code !== "string" ||
		typeof request.session?.tool !== "string" ||
		typeof request.session?.id !== "string" ||
		typeof request.choices !== "object" ||
		request.choices === null
	)
		throw new Error("Invalid hand-off request.");
	return {
		code: request.code,
		session: { tool: request.session.tool, id: request.session.id },
		choices: {
			pushUntracked: request.choices.pushUntracked === true,
			allowPublic: request.choices.allowPublic === true,
			secretNames: Array.isArray(request.choices.secretNames)
				? request.choices.secretNames.filter(
						(name): name is string => typeof name === "string",
					)
				: [],
			...(typeof request.choices.createRepository === "string" &&
			request.choices.createRepository
				? { createRepository: request.choices.createRepository }
				: {}),
		},
	};
}

/** The updater's state for the page (no message text; `off` when updates do not run). */
function updateView(): AppUpdateView {
	return updates?.view() ?? { kind: "off" };
}

function registerBridge() {
	const job = { api: APP_ORIGIN, version: APP_VERSION };
	ipcMain.on(CHANNELS.appEvent, (event) => {
		const url = event.senderFrame?.url;
		if (!url || appOriginFrom(url) !== APP_ORIGIN) return;
		const contents = event.sender;
		if (!appEventListeners.has(contents)) {
			appEventListeners.add(contents);
			// A new page subscribes again; a closed one is gone.
			const forget = () => appEventListeners.delete(contents);
			contents.once("did-navigate", forget);
			contents.once("destroyed", forget);
		}
		for (const { name, errorClass } of pendingAppEvents.splice(0))
			contents.send(CHANNELS.appEvent, name, errorClass);
	});
	ipcMain.handle(CHANNELS.openLink, (event, url: unknown) => {
		const from = event.senderFrame?.url;
		if (!from || appOriginFrom(from) !== APP_ORIGIN) return false;
		return typeof url === "string" ? links.retry(url) : false;
	});
	ipcMain.on(CHANNELS.focusWindow, (event) => {
		const url = event.senderFrame?.url;
		if (!url || appOriginFrom(url) !== APP_ORIGIN) return;
		const window = BrowserWindow.fromWebContents(event.sender);
		if (window) focus(window);
	});
	ipcMain.handle(CHANNELS.updateState, (event) => {
		fromApp(event);
		return updateView();
	});
	// A problem the app page saw (a render error, a blank chat). App pages only;
	// the report is reduced to fixed words and frame lines, then scrubbed like
	// every other event. Sent only while the sharing choice is on (the reporter).
	ipcMain.on(CHANNELS.diagnosticsReport, (event, value: unknown) => {
		try {
			fromApp(event);
		} catch {
			return;
		}
		if (!rendererReportAllowed(Date.now())) return;
		const report = parseRendererReport(value);
		if (report) reporter.record("desktop-renderer", report);
	});
	// Version, channel and build for Settings (app pages only).
	ipcMain.handle(CHANNELS.appInfo, (event) => {
		fromApp(event);
		return appInfo();
	});
	ipcMain.on(CHANNELS.updateInstall, (event) => {
		fromApp(event);
		// Not while a local chat runs: the page asks first (installWhenIdle).
		updates?.install();
	});
	ipcMain.on(CHANNELS.updateLater, (event) => {
		fromApp(event);
		updates?.remindLater();
	});
	ipcMain.on(CHANNELS.updateInstallWhenIdle, (event) => {
		fromApp(event);
		updates?.installWhenIdle();
	});
	ipcMain.on(CHANNELS.updateCancelWait, (event) => {
		fromApp(event);
		updates?.cancelWait();
	});
	// Settings' Early access switch; the menu's Help > Updates is the same choice.
	ipcMain.handle(CHANNELS.updateSetChannel, (event, value: unknown) => {
		fromApp(event);
		if (value === "beta" || value === "stable") changeUpdateChannel(value);
		return appInfo();
	});
	ipcMain.on(CHANNELS.updateCheck, (event) => {
		fromApp(event);
		updates?.checkNow();
	});
	ipcMain.handle(CHANNELS.signIn, (event, provider: unknown) => {
		fromApp(event);
		if (!isDesktopSignInProvider(provider))
			throw new Error("Invalid provider.");
		const window = BrowserWindow.fromWebContents(event.sender);
		if (window) void signInWithBrowser(window, provider, "/");
	});
	ipcMain.handle(CHANNELS.listSessions, (event) => {
		fromApp(event);
		return runWorker({ ...job, kind: "list" });
	});
	for (const [channel, kind] of [
		[CHANNELS.planHandoff, "plan"],
		[CHANNELS.runHandoff, "run"],
	] as const)
		ipcMain.handle(channel, async (event, value: unknown) => {
			fromApp(event);
			const sender = event.sender;
			const request = validRequest(value);
			// Planning only reads; running uploads sessions (and may push files).
			if (
				kind === "run" &&
				!(await confirmHandoff({
					request,
					autoAccept: devAutoConfirm({
						packaged: app.isPackaged,
						env: process.env,
					}),
					show: (options) => {
						const window = BrowserWindow.fromWebContents(sender);
						return window
							? dialog.showMessageBox(window, options)
							: dialog.showMessageBox(options);
					},
				}))
			)
				throw new Error("The hand-off was cancelled.");
			return runWorker({ ...job, kind, request }, (line) => {
				if (!sender.isDestroyed()) sender.send(CHANNELS.handoffProgress, line);
			});
		});
	ipcMain.handle(CHANNELS.cancelHandoff, (event, code: unknown) => {
		fromApp(event);
		if (typeof code !== "string") throw new Error("Invalid code.");
		return runWorker({
			...job,
			kind: "cancel",
			request: {
				code,
				// Cancel needs only the code; the session is not read.
				session: { tool: "claude", id: "" },
				choices: { pushUntracked: false, allowPublic: false, secretNames: [] },
			},
		});
	});
}

// ---- the menu --------------------------------------------------------------

function current() {
	return BrowserWindow.getFocusedWindow() ?? userWindows()[0];
}

/** One hidden probe window per Customize turn, for the self-check's checks and pictures. */
const probes = (() => {
	let push: () => number = () => 0;
	let wanted: string[] = [];
	let state: { sidebar: string | null; panel: boolean } = {
		sidebar: null,
		panel: false,
	};
	const host = createProbeHost({
		open: async () => {
			const visible = appPageWindow();
			if (!visible) return null;
			const [width = 1200, height = 800] = visible.getContentSize();
			// What the person's page has on screen now: the probe is looked at once it has the same regions.
			wanted = await visible.webContents
				.executeJavaScript(
					`["header","composer","sidebar","messages"].filter((slot) => document.querySelector('[data-slot="' + slot + '"]'))`,
					true,
				)
				.catch(() => []);
			// And in the state the person has it in (sidebar and right panel), so a look shows what they see.
			state = await visible.webContents
				.executeJavaScript(
					`({ sidebar: document.documentElement.dataset.sidebar ?? null, panel: document.querySelector('.workspace-inspector-toggle')?.getAttribute('aria-expanded') === 'true' })`,
					true,
				)
				.catch(() => ({ sidebar: null, panel: false }));
			return openProbeWindow({
				appOrigin: APP_ORIGIN,
				appVersion: APP_VERSION,
				preload: path.join(__dirname, "preload.cjs"),
				address: visible.webContents.getURL(),
				size: { width, height },
				signedIn: visible.webContents.session,
			});
		},
		pageOn: (window) => electronSelfCheckPage(window, () => push()),
		ready: async (window) => {
			const end = Date.now() + PROBE_READY_MS;
			// The regions the person's page has: waited for a few seconds, then looked at as it is.
			const slotsUntil = Date.now() + 6000;
			while (Date.now() < end) {
				const ready = await window.webContents
					.executeJavaScript(
						`Boolean(window[${JSON.stringify(SELF_CHECK_GLOBAL)}]?.ready?.()) && (${Date.now() > slotsUntil} || ${JSON.stringify(wanted)}.every((slot) => document.querySelector('[data-slot="' + slot + '"]')))`,
						true,
					)
					.catch(() => false);
				if (ready) {
					// The same sidebar and panel state as the person's window (clicked in the hidden page only).
					await window.webContents
						.executeJavaScript(
							`(async () => { const wait = () => new Promise((d) => setTimeout(d, 250)); const root = document.documentElement; if (${JSON.stringify(state.sidebar)} && root.dataset.sidebar !== ${JSON.stringify(state.sidebar)}) { document.querySelector('.left-sidebar-toggle, .sidebar-brand-toggle')?.click(); await wait(); } const toggle = document.querySelector('.workspace-inspector-toggle'); if (toggle && (toggle.getAttribute('aria-expanded') === 'true') !== ${state.panel}) { toggle.click(); await wait(); } })()`,
							true,
						)
						.catch(() => undefined);
					return;
				}
				await new Promise((done) => setTimeout(done, 50));
			}
			throw new Error(
				"The preview window's page did not show the mods folder.",
			);
		},
	});
	return {
		/** The probe-backed page; `next` is how the folder's state is sent now. */
		pageFor: (next: () => number) => {
			push = next;
			return host.page;
		},
		close: host.close,
	};
})();

/** The window showing the app's own page (the focused one first), for the Customize self-check. */
function appPageWindow() {
	const showsApp = (window: BrowserWindow | null | undefined) =>
		Boolean(
			window &&
				!window.isDestroyed() &&
				appOriginFrom(window.webContents.getURL()) === APP_ORIGIN,
		);
	const focused = BrowserWindow.getFocusedWindow();
	if (showsApp(focused)) return focused;
	return userWindows().find(showsApp) ?? null;
}

function openInApp(pathAndQuery: string) {
	const target = new URL(pathAndQuery, APP_ORIGIN).toString();
	const window = current();
	if (window) {
		void window.loadURL(target);
		focus(window);
	} else createWindow(target);
}

/** YTIMESY_UPDATE_URL, when it is this computer or a ytimesy host. */
function updateFeedOverride() {
	const origin = appOriginFrom(process.env.YTIMESY_UPDATE_URL);
	return origin && allowedAppOrigin(origin, true)
		? process.env.YTIMESY_UPDATE_URL
		: null;
}

/** Auto-update (updates.ts); null where this run does not update itself. */
let updates: ReturnType<typeof startUpdates> | null = null;
/** "Check for Updates…" was pressed: its answer is said out loud once. */
let manualCheckAsked = false;
function checkForUpdatesFromMenu() {
	manualCheckAsked = true;
	updates?.menuAction();
}

function buildMenu() {
	const mac = process.platform === "darwin";
	const update = updates?.state();
	const template: MenuItemConstructorOptions[] = [
		...(mac
			? [
					{
						label: app.name,
						submenu: [
							{ role: "about" as const },
							// The usual place on macOS, under the app's name.
							...(updates && update
								? [
										{
											label: updateMenuLabel(update, preferences.updateChannel),
											enabled:
												update.kind !== "checking" &&
												update.kind !== "downloading",
											click: checkForUpdatesFromMenu,
										},
									]
								: []),
							{ type: "separator" as const },
							{ role: "services" as const },
							{ type: "separator" as const },
							{ role: "hide" as const },
							{ role: "hideOthers" as const },
							{ role: "unhide" as const },
							{ type: "separator" as const },
							{ role: "quit" as const },
						],
					},
				]
			: []),
		{
			label: "File",
			submenu: [
				{
					label: "New Window",
					accelerator: "CmdOrCtrl+N",
					click: () => createWindow(),
				},
				{
					label: "Settings…",
					accelerator: "CmdOrCtrl+,",
					click: () => openInApp("/?settings=account"),
				},
				{
					label: "This Computer…",
					click: () => openInApp("/?settings=computer"),
				},
				{
					label: "Continue a Local Session…",
					accelerator: "CmdOrCtrl+Shift+L",
					click: () => openInApp("/?settings=import"),
				},
				{ type: "separator" },
				{
					label: "Launch at Login",
					type: "checkbox",
					checked: preferences.launchAtLogin,
					click: (item) => changeLaunchAtLogin(item.checked),
				},
				...(!mac && updates && update
					? [
							{ type: "separator" as const },
							{
								label: updateMenuLabel(update, preferences.updateChannel),
								enabled:
									update.kind !== "checking" && update.kind !== "downloading",
								click: checkForUpdatesFromMenu,
							},
						]
					: []),
				{ type: "separator" },
				mac
					? { role: "close" }
					: {
							label: "Quit ytimesy",
							accelerator: "Ctrl+Q",
							click: () => quit(),
						},
			],
		},
		{ role: "editMenu" },
		{
			label: "View",
			submenu: [
				{ role: "reload" },
				{ role: "forceReload" },
				{ role: "toggleDevTools" },
				{ type: "separator" },
				{ role: "resetZoom" },
				{ role: "zoomIn" },
				{ role: "zoomOut" },
				{ type: "separator" },
				{ role: "togglefullscreen" },
			],
		},
		{
			label: "Go",
			submenu: [
				{
					label: "Back",
					accelerator: mac ? "Cmd+[" : "Alt+Left",
					click: () => current()?.webContents.navigationHistory.goBack(),
				},
				{
					label: "Forward",
					accelerator: mac ? "Cmd+]" : "Alt+Right",
					click: () => current()?.webContents.navigationHistory.goForward(),
				},
				{
					label: "Home",
					accelerator: "CmdOrCtrl+Shift+H",
					click: () => openInApp("/"),
				},
			],
		},
		{ role: "windowMenu" },
		{
			role: "help",
			submenu: [
				{
					// The version in one copyable line (also in Settings).
					label: `ytimesy ${versionLine(appInfo())}`,
					click: () => clipboard.writeText(versionLine(appInfo())),
				},
				{ type: "separator" },
				...(updates
					? [
							{
								label: "Updates",
								submenu: (["stable", "beta"] as const).map((channel) => ({
									label: channel === "stable" ? "Stable" : "Early access",
									type: "radio" as const,
									checked: preferences.updateChannel === channel,
									click: () => changeUpdateChannel(channel),
								})),
							},
							{ type: "separator" as const },
						]
					: []),
				{
					label: "ytimesy Website",
					click: () => void shell.openExternal(APP_ORIGIN),
				},
				{
					label: "Report an Issue",
					click: () =>
						void shell.openExternal(
							"https://github.com/y-times-y/ytimesy/issues/new",
						),
				},
				{ type: "separator" },
				...(mods
					? [
							{
								label: modsLine().safeMode
									? "Mods off (safe mode)"
									: `Mods on: ${modsLine().on}`,
								enabled: false,
							},
							{
								label: "Safe Mode (turn off all mods)",
								type: "checkbox" as const,
								accelerator: SAFE_MODE_ACCELERATOR,
								checked: mods.safeMode().on,
								click: () => {
									mods?.setSafeMode(!mods.safeMode().on, "menu");
									refreshChrome();
								},
							},
							{ type: "separator" as const },
						]
					: []),
				{ label: "Diagnostics…", click: () => void showDiagnostics() },
				{ label: "Copy Diagnostics", click: () => copyDiagnostics() },
				{ label: "Save Diagnostics…", click: () => void saveDiagnostics() },
				{
					label: "Diagnostics",
					submenu: [
						{
							label: "Local store check",
							click: () => void showLocalStoreCheck(),
						},
					],
				},
			],
		},
	];
	Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---- start -----------------------------------------------------------------

app.on("window-all-closed", () => {
	if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => showWindow());

/** The window again (from the tray, the Dock, a second start), or a new one. */
function showWindow() {
	const window = userWindows()[0];
	if (window) focus(window);
	else createWindow(pagesOpen ? APP_ORIGIN : null);
}

/** Quit, after asking when local chats are running here. */
function quit() {
	app.quit();
}

// Every way of quitting (the menu, the tray, an update's restart, the OS)
// asks first while a local chat runs on this computer.
app.on("before-quit", (event) => {
	probes.close();
	if (quitting) return;
	const question = quitQuestion(local?.state() ?? null);
	if (question) {
		const window = current();
		const options = {
			type: "warning" as const,
			message: question.message,
			detail: question.detail,
			buttons: ["Keep Running", "Quit Anyway"],
			defaultId: 0,
			cancelId: 0,
			noLink: true,
		};
		const answer = window
			? dialog.showMessageBoxSync(window, options)
			: dialog.showMessageBoxSync(options);
		if (answer !== 1) {
			event.preventDefault();
			updates?.installStopped();
			return;
		}
	}
	quitting = true;
	// Ends every page's helper process and bridge with the app.
	browser?.closeAll();
	terminals?.closeAll();
	local?.stop();
	void computer?.shutdown();
});

function changeUpdateChannel(channel: UpdateChannel) {
	if (preferences.updateChannel === channel) return;
	setPreferences({ updateChannel: channel });
	updates?.setChannel(channel);
	applyAboutPanel();
}

/** Whether this build is signed with a Developer ID (macOS only; null elsewhere or until known). */
let buildSigned: boolean | null = null;

/** What the app says about its own version (About, Settings, diagnostics). */
function appInfo(): AppVersionInfo {
	return {
		version: APP_VERSION,
		channel: preferences.updateChannel,
		commit: BUILD_COMMIT,
		signed: buildSigned,
	};
}

/** The About panel (the app menu's "About ytimesy" on macOS) names the version and build. */
function applyAboutPanel() {
	app.setAboutPanelOptions(aboutPanelOptions(appInfo()));
}

/** macOS: reads the app bundle's signature once; an unsigned build cannot install updates. */
async function readBuildSigned(): Promise<boolean | null> {
	if (process.platform !== "darwin" || !app.isPackaged) return null;
	// ".../ytimesy.app/Contents/MacOS/ytimesy" -> ".../ytimesy.app"
	const bundle = path.resolve(app.getPath("exe"), "..", "..", "..");
	return new Promise((resolve) => {
		execFile("codesign", ["-dvv", bundle], (error, _out, report) => {
			resolve(error && !report ? null : isDeveloperIdSignature(report));
		});
	});
}

/** An app opened from its download window or from Downloads offers to move (move-to-applications.ts). */
function offerMoveToApplications() {
	return offerMove({
		platform: process.platform,
		packaged: app.isPackaged,
		exe: app.getPath("exe"),
		version: APP_VERSION,
		quiet: HIDDEN_START || hiddenRun(),
		declined: preferences.moveDeclined,
		decline: (version) => setPreferences({ moveDeclined: version }),
		installedVersion: () =>
			new Promise((resolve) => {
				execFile(
					"/usr/bin/plutil",
					[
						"-extract",
						"CFBundleShortVersionString",
						"raw",
						path.join(INSTALLED_APP, "Contents", "Info.plist"),
					],
					{ timeout: 5000 },
					(error, out) => resolve(error ? null : out.trim() || null),
				);
			}),
		ask: async () => {
			const { response } = await dialog.showMessageBox({
				type: "question",
				message: "Move ytimesy to Applications?",
				detail: "It can't update itself from where it is now.",
				buttons: ["Move to Applications", "Not Now"],
				defaultId: 0,
				cancelId: 1,
				noLink: true,
			});
			return response === 0;
		},
		// Replaces an older copy (the older one goes to the Trash).
		move: () => app.moveToApplicationsFolder({ conflictHandler: () => true }),
		openInstalled: () => {
			app.relaunch({
				execPath: path.join(INSTALLED_APP, "Contents", "MacOS", "ytimesy"),
				args: [],
			});
			app.quit();
		},
		failed: async () => {
			await dialog.showMessageBox({
				type: "warning",
				message: "ytimesy couldn't be moved",
				detail:
					"Quit ytimesy, then drag it into your Applications folder in Finder.",
				buttons: ["OK"],
				noLink: true,
			});
		},
	});
}

/**
 * Rollback (update-health.ts): this start is counted, a start that stays up
 * a minute marks the version good, and a version that keeps failing to start
 * checks the feed at once (a rolled-back channel goes back by itself) and
 * offers the last good version's installer.
 */
function guardUpdateHealth() {
	const health = recordStart(USER_DATA, APP_VERSION);
	setTimeout(() => {
		const working = userWindows().some(
			(window) => !window.webContents.isCrashed(),
		);
		if (working) recordHealthy(USER_DATA, APP_VERSION);
	}, HEALTHY_AFTER_MS).unref();
	const failing = failingVersion(health);
	if (!failing) return;
	reportAppEvent("update_failed");
	updates?.checkNow();
	void dialog
		.showMessageBox({
			type: "warning",
			message: `ytimesy ${failing.failing} isn't starting properly`,
			detail: `The version before it (${failing.lastGood}) worked on this computer. ytimesy is looking for a fixed version now; you can also download ${failing.lastGood} again.`,
			buttons: [`Download ${failing.lastGood}`, "Keep This Version"],
			defaultId: 0,
			cancelId: 1,
			noLink: true,
		})
		.then(({ response }) => {
			if (response === 0)
				void shell.openExternal(releasePage(failing.lastGood));
		});
}

function changeLaunchAtLogin(enabled: boolean) {
	try {
		setLaunchAtLogin({
			enabled,
			platform: process.platform,
			env: process.env,
			home: os.homedir(),
			execPath: process.execPath,
			setLoginItemSettings: (settings) => app.setLoginItemSettings(settings),
		});
		setPreferences({ launchAtLogin: enabled });
	} catch {
		notify("Launch at login could not be changed", "Try again from the menu.");
		trayMenu.again();
		refreshChrome();
	}
}

// ---- the tray or menu bar icon (tray.ts) -----------------------------------

let tray: Tray | null = null;
/** The icon has its menu, and changes reach it (macOS puts it up in steps: tray-icon.ts). */
let trayReady = false;
/** This desktop shows an icon, or will in a moment. */
let trayExpected = true;

function createTray() {
	const icon = () =>
		nativeImage
			.createFromPath(path.join(__dirname, "tray.png"))
			.resize({ width: process.platform === "darwin" ? 18 : 22 });
	showIcon({
		platform: process.platform,
		stopped: () => quitting,
		create: (empty) => {
			tray = new Tray(empty ? nativeImage.createEmpty() : icon());
			// Windows and Linux open the window on a click; the menu is on right-click.
			tray.on("click", () => {
				if (process.platform !== "darwin") showWindow();
			});
		},
		picture: () => tray?.setImage(icon()),
		menu: () => {
			tray?.setToolTip("ytimesy");
			trayReady = true;
			refreshChrome();
		},
		// A Linux desktop without a tray: the window and its menu still work.
		failed: () => {
			tray = null;
			trayExpected = false;
		},
	});
}
const trayMenu = whenChanged((menu) =>
	tray?.setContextMenu(Menu.buildFromTemplate(menu)),
);

/** The tray's and the app menu's states, after anything they show changed. */
function refreshChrome() {
	if (trayReady) {
		const update = updates?.state();
		trayMenu.show(
			trayMenuTemplate(
				{
					local: local?.state() ?? null,
					launchAtLogin: preferences.launchAtLogin,
					keepRunningInTray: preferences.keepRunningInTray,
					platform: process.platform,
					updateLabel: update
						? updateMenuLabel(update, preferences.updateChannel)
						: null,
				},
				{
					open: showWindow,
					openComputerSettings: () => openInApp("/?settings=computer"),
					setLaunchAtLogin: changeLaunchAtLogin,
					setKeepRunningInTray: (enabled) =>
						setPreferences({ keepRunningInTray: enabled }),
					update: () => updates?.menuAction(),
					quit,
				},
			),
		);
	}
	if (app.isReady()) buildMenu();
}

let local: Awaited<ReturnType<typeof startLocalChats>> | null = null;
let mods: ModsService | null = null;
/** The running full-access plugins' tools (given to the local runner once it starts). */
let pluginTools: readonly PluginToolOffer[] = [];
/** The running mods' reply-block renderers, kept for a local host started after them. */
let replyRenderers: readonly ReplyRenderer[] = [];
/** The tools this app adds to its chats: app_customize (with the mods folder), then allowed plugins'. */
const chatTools = (): readonly PluginToolOffer[] =>
	mods
		? [
				APP_CUSTOMIZE_OFFER,
				...pluginTools.filter((offer) => offer.name !== APP_CUSTOMIZE_TOOL),
			]
		: pluginTools;
/** Turns whose start the plugins heard already. */
const startedTurns = new Set<string>();
/** The Terminal tab's shells (terminal/manager.ts): one per chat on this computer. */
let terminals: TerminalManager | null = null;

const starting = app.whenReady().then(async () => {
	if (hiddenRun()) app.dock?.hide();
	// A monitor unplugged or rescaled: every window stays reachable.
	const recheck = () => {
		for (const window of userWindows()) keepWindowOnScreen(window);
	};
	screen.on("display-removed", recheck);
	screen.on("display-metrics-changed", recheck);
	// The connection the first page needs opens while the rest starts.
	session.defaultSession.preconnect({ url: APP_ORIGIN, numSockets: 1 });
	// Before anything else opens: a copy that updates could never replace.
	if ((await offerMoveToApplications()) === "leaving") return;
	// Crash and error diagnostics start before any window exists.
	startDiagnostics();
	// With a saved choice the crash reporter starts now; on the first run it
	// starts when the first page has told us the choice (applyChoice).
	if (hasSavedChoice(USER_DATA)) void startCrashReporter(true);
	// The usage choice can change in Settings without a page load: look again.
	setInterval(() => {
		for (const window of userWindows()) void readChoiceFrom(window.webContents);
	}, 30_000).unref();
	// git and gh as the user's terminal finds them (the hand-off pushes with them).
	const shellPath = fixShellPath();
	app.userAgentFallback = `${app.userAgentFallback} ${DESKTOP_USER_AGENT_PRODUCT}/${APP_VERSION}`;
	session.defaultSession.setPermissionRequestHandler(
		(contents, permission, callback, details) =>
			callback(
				allowPermission(
					permission,
					details.requestingUrl ?? contents?.getURL(),
					"mediaTypes" in details ? details.mediaTypes : [],
				),
			),
	);
	session.defaultSession.setPermissionCheckHandler(
		(_contents, permission, origin, details) =>
			allowPermission(permission, origin, [details.mediaType]),
	);
	registerBridge();
	registerWindowDrag();
	// Customizations (mods/): the mods folder, hot reload, safe mode and full-access
	// plugins start on the page's first call (mods-gate.ts), which it makes only
	// with the server's customization flag on. Until then `mods` stays null: no
	// folder, watcher, plugin process or tool, and no Help menu items.
	lazyMods<ModsService>({
		ipc: ipcMain,
		fromApp,
		onStarted: (service) => {
			mods = service;
			local?.setPluginTools(chatTools());
			refreshChrome();
		},
		start: (ipc) =>
			startMods({
				ipc,
				fromApp,
				userData: USER_DATA,
				argv: process.argv,
				// The hidden probe window gets the folder's changes too: it renders the pending change.
				sendToApp: (channel, value) => {
					for (const window of BrowserWindow.getAllWindows()) {
						const contents = window.webContents;
						if (
							!contents.isDestroyed() &&
							appOriginFrom(contents.getURL()) === APP_ORIGIN
						)
							contents.send(channel, value);
					}
				},
				allowModsFolder: () => local?.allowModsFolder() ?? null,
				// The Customize chat's self-check runs in the app's own page.
				// The Customize chat's checks and pictures are made in a hidden probe window, never in the person's own (mods/probe-window.ts).
				selfCheckPage: (push) =>
					appPageWindow() ? probes.pageFor(push) : null,
				onChanged: () => refreshChrome(),
				// Each allowed full-access plugin runs in a utility process of its own:
				// never in the page or in this process.
				spawnPlugin: (folder) => {
					const child = utilityProcess.fork(
						path.join(__dirname, "plugin-worker.cjs"),
						[],
						{ serviceName: `ytimesy plugin ${folder}`, stdio: "ignore" },
					);
					return {
						postMessage: (message) => child.postMessage(message),
						onMessage: (listener) =>
							child.on("message", (message) => listener(message as never)),
						onExit: (listener) => child.on("exit", (code) => listener(code)),
						kill: () => {
							child.kill();
						},
					};
				},
				onPluginTools: (tools) => {
					pluginTools = tools;
					local?.setPluginTools(chatTools());
				},
				onReplyRenderers: (renderers) => {
					replyRenderers = renderers;
					local?.setReplyRenderers(renderers);
				},
			}).catch((error: unknown) => {
				console.error("[mods] not started:", error);
				return null;
			}),
	});
	// The built-in browser for local chats: made now, its page only on first use.
	const builtInBrowser = createBrowserController({
		appOrigin: APP_ORIGIN,
		// The page tools' helper (browser-tools/): macOS builds carry it.
		toolsBinary: () =>
			browserToolsPath({
				platform: process.platform,
				resourcesPath: process.resourcesPath,
				packaged: app.isPackaged,
				// The package folder (dist/ is one level down) when running from the sources.
				sourceDir: path.join(__dirname, ".."),
			}),
		push: (event) => {
			for (const window of userWindows())
				if (!window.isDestroyed())
					window.webContents.send(CHANNELS.browserEvent, event);
		},
	});
	browser = builtInBrowser;
	registerBrowserIpc({ controller: builtInBrowser, fromApp });
	// Opt-in computer use on a Mac (computer/controller.ts): off until the person turns it on in Settings.
	const devComputerAnswer = devComputerAnswers({
		packaged: app.isPackaged,
		env: process.env,
	});
	const computerUse = createComputerController({
		platform: process.platform,
		packaged: app.isPackaged,
		resourcesPath: process.resourcesPath,
		// The package folder (dist/ is one level down) when running from the sources.
		sourceDir: path.join(__dirname, ".."),
		userData: USER_DATA,
		...(devComputerFake({ packaged: app.isPackaged, env: process.env })
			? { forceAvailable: true, start: startDevHelper }
			: {}),
		getEnabled: () => preferences.computerUse,
		setEnabled: (enabled) => {
			setPreferences({ computerUse: enabled });
			local?.computerEnabled(enabled);
		},
		confirm: (request, signal) =>
			confirmComputerUse({
				autoAccept: false,
				...(signal ? { signal } : {}),
				...(devComputerAnswer ? { devAnswer: devComputerAnswer } : {}),
				show: (options) => {
					const window = BrowserWindow.getFocusedWindow() ?? current();
					return window
						? dialog.showMessageBox(window, options)
						: dialog.showMessageBox(options);
				},
				request: {
					app: request.app.name,
					tier: request.tier,
					remote: request.origin !== "window",
					action: request.action,
				},
			}),
		push: (event) => {
			for (const window of userWindows())
				if (!window.isDestroyed())
					window.webContents.send(CHANNELS.computerEvent, event);
		},
		openExternal: (url) =>
			devOpenAddress ? devOpenAddress(url) : void shell.openExternal(url),
	});
	computer = computerUse;
	registerComputerIpc({ controller: computerUse, fromApp });
	// Development only (scripts/desktop-dev.ts): start signed in on a local
	// web app. Never in an installed build.
	const devSession = devSessionCookie({
		packaged: app.isPackaged,
		env: process.env,
	});
	if (devSession)
		await session.defaultSession.cookies.set({
			url: APP_ORIGIN,
			name: "better-auth.session_token",
			value: devSession,
		});
	// The page's answer waits for what follows; its request does not.
	holdFirstPage(session.defaultSession.webRequest, APP_ORIGIN, firstPage);
	// On screen now, on its loading page: what follows can take seconds with a
	// slow shell profile, and an update should be back at once.
	if (!HIDDEN_START && userWindows().length === 0) createWindow(null);
	await shellPath;
	// Local chats: this computer runs its paired user's local chats.
	local = await startLocalChats({
		browser: (message, reply) =>
			handleWorkerBrowserMessage(builtInBrowser.service, message, reply),
		computer: (message, reply) =>
			handleWorkerComputerMessage(computerUse.service, message, reply),
		computerEnabled: () => computerUse.status().enabled,
		computerAvailable: () => computerUse.status().available,
		userData: app.getPath("userData"),
		appOrigin: APP_ORIGIN,
		appVersion: APP_VERSION,
		fromApp,
		isAppUrl: (url) => appOriginFrom(url) === APP_ORIGIN,
		report: reportAppEvent,
		reportFailure: (error, errorClass) =>
			reporter.record("desktop-runner", {
				type: "runner-failed",
				...(error === undefined
					? { errorClass: errorClass ?? "TurnFailedError" }
					: { error }),
			}),
		reportFolderCheck: (folder) =>
			reporter.record("desktop-runner", {
				type: "runner-failed",
				errorClass:
					folder.outcome === "opened"
						? "FolderLookRetriedError"
						: "FolderRefusedError",
				folder,
			}),
		reportStoreReset: (restored) =>
			reporter.record("desktop-runner", {
				type: "runner-failed",
				errorClass: restored ? "StoreRestoredError" : "StoreResetError",
			}),
		// ytimesy's hosts only (a local server in development and the harness).
		allowEdge: (origin) => edgeAllowed(origin, APP_ORIGIN, app.isPackaged),
		onChange: () => scheduleRefresh(),
		onTurnSettled: (event) => {
			void mods?.checkpointAfterTurn(event.items, event.turnId);
			mods?.pluginHook("turn.finished", {
				chatId: event.sessionId,
				outcome: (event as { settled?: string }).settled ?? null,
			});
		},
		onTurnProgress: (event) => {
			if (startedTurns.has(event.turnId)) return;
			startedTurns.add(event.turnId);
			if (startedTurns.size > 200) startedTurns.clear();
			mods?.pluginHook("turn.started", { chatId: event.sessionId });
		},
		customize: (call) => (mods ? mods.customize(call) : Promise.resolve(null)),
		htmlPreview: createHtmlPreview(openElectronPreviewPage),
		pluginCall: (name, toolInput, cwd) =>
			// Every chat here may change the app itself (app-customize.ts).
			name === APP_CUSTOMIZE_TOOL && mods
				? mods.appCustomize(toolInput)
				: mods?.pluginCall
					? mods.pluginCall(name, toolInput, cwd)
					: Promise.reject(new Error("Full-access plugins are off.")),
	});
	local.setPluginTools(chatTools());
	local.setReplyRenderers(replyRenderers);
	// The Terminal tab: a real shell per chat, in the chat's worktree on this
	// computer. Its output goes only to the window that opened it.
	const shells = createTerminalManager({
		spawn: (file, args, options) => {
			const spawn = nodePtySpawn();
			if (!spawn) throw new Error("node-pty has no binary for this computer.");
			return spawn(file, args, options);
		},
		shell: () =>
			terminalShell(
				process.platform,
				process.env,
				undefined,
				writeBrowserHelper(path.join(USER_DATA, "terminal-open")),
			),
		push: (owner, event) => {
			const contents = owner as WebContents;
			if (!contents.isDestroyed()) contents.send(CHANNELS.terminalEvent, event);
		},
	});
	terminals = shells;
	// Programs in the terminal that open a page (npm's login) ask the app: same hand-off as a click.
	watchBrowserRequests(path.join(USER_DATA, "terminal-open"), (url) => {
		void links.open(url);
	});
	registerTerminalIpc({
		ipc: ipcMain,
		manager: shells,
		fromApp,
		resolveCwd: (folder, sessionId) =>
			chatWorktreeToReveal(
				folder,
				sessionId,
				(picked) => local?.allowsFolder(picked) ?? false,
			),
	});
	// Development only: an update without a feed (dev-hooks.ts); null otherwise.
	const fakeUpdate = devFakeUpdate({
		packaged: app.isPackaged,
		env: process.env,
	});
	buildSigned = await readBuildSigned();
	applyAboutPanel();
	if (
		fakeUpdate ||
		updatesEnabled({
			packaged: app.isPackaged,
			env: process.env,
			platform: process.platform,
		})
	)
		updates = startUpdates({
			// An unsigned macOS build cannot install updates: it says a new version
			// exists and sends the person to download it (updates.ts).
			installable: fakeUpdate
				? fakeUpdate.installable
				: !(process.platform === "darwin" && buildSigned === false),
			openDownload: () => void shell.openExternal(DOWNLOAD_PAGE),
			// The server's oldest supported version (fails open when it cannot answer).
			versionPolicy: () =>
				fetchVersionPolicy({ fetch: globalThis.fetch, origin: APP_ORIGIN }),
			updater: fakeUpdate
				? (fakeUpdate.updater as unknown as AppUpdater)
				: autoUpdater,
			// macOS: electron-updater says "downloaded" before the system's updater has
			// the file; the restart is offered when it does.
			...(fakeUpdate?.onStaged
				? { onStaged: fakeUpdate.onStaged }
				: !fakeUpdate && process.platform === "darwin"
					? {
							onStaged: (staged: () => void) => {
								nativeUpdater.on("update-downloaded", staged);
							},
						}
					: {}),
			...(fakeUpdate ? {} : { platform: process.platform }),
			channel: preferences.updateChannel,
			currentVersion: fakeUpdate?.currentVersion ?? APP_VERSION,
			...(fakeUpdate
				? {
						firstCheckDelayMs: fakeUpdate.firstCheckDelayMs,
						...(fakeUpdate.checkEveryMs
							? { checkEveryMs: fakeUpdate.checkEveryMs }
							: {}),
						...(fakeUpdate.resumeCheckDelayMs
							? { resumeCheckDelayMs: fakeUpdate.resumeCheckDelayMs }
							: {}),
						...(fakeUpdate.failedCheckRetryMs
							? { failedCheckRetryMs: fakeUpdate.failedCheckRetryMs }
							: {}),
					}
				: {}),
			// A Mac that wakes from sleep checks soon after (the hook's wake file is
			// the same path for a driven run).
			onResume: (wake) => {
				powerMonitor.on("resume", wake);
				fakeUpdate?.watchWake(wake);
			},
			snooze: {
				read: () => preferences.updateSnooze,
				write: (value) => setPreferences({ updateSnooze: value }),
			},
			localBusy: () => fakeUpdate?.busy() || (local?.state().running ?? 0) > 0,
			onState: (state) => {
				refreshChrome();
				if (
					manualCheckAsked &&
					state.kind !== "checking" &&
					state.kind !== "idle"
				) {
					manualCheckAsked = false;
					const said = manualCheckResult(
						state,
						shownDesktopVersion(APP_VERSION, preferences.updateChannel),
					);
					if (said) {
						const options = {
							type: "info" as const,
							buttons: ["OK"],
							...said,
						};
						const parent = BrowserWindow.getFocusedWindow();
						void (parent
							? dialog.showMessageBox(parent, options)
							: dialog.showMessageBox(options));
					}
				}
				for (const window of userWindows())
					if (!window.isDestroyed())
						window.webContents.send(CHANNELS.updateEvent, updateView());
			},
			report: reportAppEvent,
			// The page asks "Restart to update / Remind me later" while the app is in
			// front; with it behind, a system notice says an update is ready.
			notifyReady: (version) => {
				if (BrowserWindow.getFocusedWindow()) return;
				if (!Notification.isSupported()) return;
				const notice = new Notification({
					title: `ytimesy ${version} is ready`,
					body: "Restart to update. It also installs when you quit.",
					silent: true,
				});
				notice.on("click", () => showWindow());
				notice.show();
			},
			// Another feed: a local one (the update test) or a ytimesy host.
			...(updateFeedOverride()
				? { feedUrl: updateFeedOverride() as string }
				: {}),
		});
	fakeUpdate?.watchBusy(() => updates?.localChanged());
	buildMenu();
	createTray();
	if (app.isPackaged) guardUpdateHealth();
	const link =
		pendingLink ??
		process.argv.find((value) => value.startsWith(`${PROTOCOL}:`));
	pendingLink = null;
	const target = link ? deepLinkTarget(link, APP_ORIGIN) : null;
	// Started at login: the page loads (notifications, local chats) behind
	// the tray icon, and shows when the person opens it.
	openPages(target ?? APP_ORIGIN);
	if (HIDDEN_START) createWindow(null, !trayExpected);
});
// A start that failed part way still opens the app's page.
void starting.finally(() => openPages(APP_ORIGIN));

/** Coalesces bursts of local-state changes into one tray and menu rebuild. */
let refreshTimer: NodeJS.Timeout | undefined;
function scheduleRefresh() {
	clearTimeout(refreshTimer);
	refreshTimer = setTimeout(refreshChrome, 250);
	// A waiting update installs once the last local chat has ended.
	updates?.localChanged();
}
