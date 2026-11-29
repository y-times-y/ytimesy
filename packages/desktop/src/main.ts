/**
 * The ytimesy desktop app: the ytimesy web app in its own window (the same
 * pages, so cloud chats work exactly as on the web), plus what only an app on
 * the user's computer can do, through `window.ytimesyDesktop`: list the
 * coding-agent sessions on this computer and continue one in the cloud.
 */
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import {
	app,
	BrowserWindow,
	type IpcMainInvokeEvent,
	ipcMain,
	Menu,
	type MenuItemConstructorOptions,
	screen,
	session,
	shell,
	type WebContents,
} from "electron";
import { autoUpdater } from "electron-updater";
import type { DesktopEventName } from "../../../src/domain/analytics.ts";
import {
	DESKTOP_USER_AGENT_PRODUCT,
	type HandoffRequest,
} from "../../../src/domain/desktop-bridge.ts";
import {
	type BrowserSignInResult,
	browserSignInProvider,
	exchangeRequest,
	isBrowserSignInStart,
	returnToOf,
	startBrowserSignIn,
} from "./browser-sign-in.ts";
import { CHANNELS, PRELOAD_ARGUMENT } from "./channels.ts";
import { startLocalChats } from "./local/host.ts";
import type { WorkerJob, WorkerMessage } from "./local/worker.ts";
import {
	appOriginFrom,
	classifyNavigation,
	deepLinkTarget,
} from "./navigation.ts";
import { fixShellPath } from "./shell-path.ts";
import { startUpdates, updateMenuLabel, updatesEnabled } from "./updates.ts";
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

/** `--app-url=…`, then YTIMESY_APP_URL, then ytimesy.com. */
function configuredOrigin() {
	const flag = process.argv
		.find((value) => value.startsWith("--app-url="))
		?.slice("--app-url=".length);
	for (const candidate of [flag, process.env.YTIMESY_APP_URL]) {
		const origin = appOriginFrom(candidate);
		if (origin) return origin;
	}
	return DEFAULT_APP_URL;
}

const APP_ORIGIN = configuredOrigin();
const APP_VERSION = app.getVersion();

// ---- one app, many windows -------------------------------------------------

if (!app.requestSingleInstanceLock()) app.quit();

if (process.defaultApp && process.argv[1])
	app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [
		path.resolve(process.argv[1]),
	]);
else app.setAsDefaultProtocolClient(PROTOCOL);

function openDeepLink(link: string) {
	const target = deepLinkTarget(link, APP_ORIGIN);
	if (!target) return;
	const window = BrowserWindow.getAllWindows()[0];
	if (window) {
		void window.loadURL(target);
		focus(window);
	} else createWindow(target);
}

function focus(window: BrowserWindow) {
	if (window.isMinimized()) window.restore();
	window.show();
	window.focus();
}

app.on("second-instance", (_event, argv) => {
	const link = argv.find((value) => value.startsWith(`${PROTOCOL}:`));
	if (link) return openDeepLink(link);
	const window = BrowserWindow.getAllWindows()[0];
	if (window) focus(window);
	else createWindow();
});

// macOS hands links over before or after the app is ready.
let pendingLink: string | null = null;
app.on("open-url", (event, link) => {
	event.preventDefault();
	if (app.isReady()) openDeepLink(link);
	else pendingLink = link;
});

// ---- what the app reports ---------------------------------------------------

/**
 * Events the app itself saw, kept until an app page listens (onAppEvent) and
 * then handed to it: the page sends them to analytics under the user's
 * consent. The app has no tracker of its own. Bounded, oldest dropped.
 */
const pendingAppEvents: DesktopEventName[] = [];
function reportAppEvent(name: DesktopEventName) {
	pendingAppEvents.push(name);
	if (pendingAppEvents.length > 50) pendingAppEvents.shift();
}

// ---- the window ------------------------------------------------------------

function offlinePage(target: string) {
	// pathToFileURL: a plain `file://` + path breaks on Windows drive letters.
	const url = pathToFileURL(path.join(__dirname, "offline.html"));
	url.searchParams.set("target", target);
	return url.toString();
}

// ---- GitHub and Google sign-in in the browser (browser-sign-in.ts) ----------

function signInWaitPage(input: {
	readonly provider: string;
	readonly start?: string;
	readonly error?: string;
}) {
	const url = pathToFileURL(path.join(__dirname, "sign-in-wait.html"));
	url.searchParams.set("provider", input.provider);
	url.searchParams.set("back", new URL("/auth/sign-in", APP_ORIGIN).toString());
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
		void window.loadURL(
			signInWaitPage({ provider, start: started.startUrl }),
		);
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

function createWindow(target = APP_ORIGIN) {
	const saved = readWindowState(app.getPath("userData"));
	const placed = visibleOn(
		saved,
		screen.getAllDisplays().map((display) => display.workArea),
	);
	// A second window opens beside the first, not on top of it.
	const others = BrowserWindow.getAllWindows().length;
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
		backgroundColor: "#0b0b0c",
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
			],
		},
	});
	if (saved.maximized && !others) window.maximize();
	window.once("ready-to-show", () => window.show());
	rememberState(window);
	guardWindowPlacement(window);
	// The main frame failed to load (offline, DNS, server down): say so, with Retry.
	window.webContents.on(
		"did-fail-load",
		(_event, code, _description, url, isMainFrame) => {
			// -3 is an aborted load (a new navigation replaced it).
			if (!isMainFrame || code === -3) return;
			if (url.startsWith("file:")) return;
			reportAppEvent("offline_shown");
			void window.loadURL(offlinePage(url || APP_ORIGIN));
		},
	);
	// A crashed page (out of memory, a renderer bug) comes back on its own.
	window.webContents.on("render-process-gone", (_event, details) => {
		if (details.reason === "clean-exit") return;
		reportAppEvent("page_crashed");
		if (!window.isDestroyed()) window.webContents.reload();
	});
	void window.loadURL(target);
	return window;
}

/** Links and new windows, for every page this app shows. */
function guardContents(contents: WebContents) {
	/** Sign-in pages in the browser instead (browser-sign-in.ts); true when handled. */
	const toBrowser = (url: string) => {
		if (isBrowserSignInStart(url, APP_ORIGIN)) {
			void shell.openExternal(url);
			return true;
		}
		const from = contents.getURL();
		const provider = browserSignInProvider(url, from, APP_ORIGIN);
		const window = BrowserWindow.fromWebContents(contents);
		if (!provider || !window) return false;
		void signInWithBrowser(window, provider, returnToOf(from));
		return true;
	};
	contents.on("will-navigate", (event, url) => {
		if (toBrowser(url)) return event.preventDefault();
		const kind = classifyNavigation(url, APP_ORIGIN);
		if (kind === "app" || kind === "sign-in") return;
		// The offline page's Retry goes to the app (classified "app" above).
		event.preventDefault();
		if (kind === "external") void shell.openExternal(url);
	});
	// Redirects (sign-in back to the app) follow the same rule.
	contents.on("will-redirect", (event, url) => {
		if (toBrowser(url)) return event.preventDefault();
		const kind = classifyNavigation(url, APP_ORIGIN);
		if (kind === "app" || kind === "sign-in") return;
		event.preventDefault();
		if (kind === "external") void shell.openExternal(url);
	});
	contents.setWindowOpenHandler(({ url }) => {
		if (toBrowser(url)) return { action: "deny" };
		const kind = classifyNavigation(url, APP_ORIGIN);
		if (kind === "app") {
			createWindow(url);
			return { action: "deny" };
		}
		if (kind !== "block") void shell.openExternal(url);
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

function allowPermission(permission: string, origin: string | undefined) {
	return (
		origin !== undefined &&
		appOriginFrom(origin) === APP_ORIGIN &&
		ALLOWED_PERMISSIONS.has(permission)
	);
}

// ---- the local bridge ------------------------------------------------------

/** Only the app's own pages may use the bridge (the preload checks too). */
function fromApp(event: IpcMainInvokeEvent) {
	const url = event.senderFrame?.url;
	if (!url || appOriginFrom(url) !== APP_ORIGIN)
		throw new Error("Not available on this page.");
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

function registerBridge() {
	const job = { api: APP_ORIGIN, version: APP_VERSION };
	ipcMain.on(CHANNELS.appEvent, (event) => {
		const url = event.senderFrame?.url;
		if (!url || appOriginFrom(url) !== APP_ORIGIN) return;
		for (const name of pendingAppEvents.splice(0))
			event.sender.send(CHANNELS.appEvent, name);
	});
	ipcMain.handle(CHANNELS.listSessions, (event) => {
		fromApp(event);
		return runWorker({ ...job, kind: "list" });
	});
	for (const [channel, kind] of [
		[CHANNELS.planHandoff, "plan"],
		[CHANNELS.runHandoff, "run"],
	] as const)
		ipcMain.handle(channel, (event, value: unknown) => {
			fromApp(event);
			const sender = event.sender;
			return runWorker(
				{ ...job, kind, request: validRequest(value) },
				(line) => {
					if (!sender.isDestroyed())
						sender.send(CHANNELS.handoffProgress, line);
				},
			);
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
	return BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
}

function openInApp(pathAndQuery: string) {
	const target = new URL(pathAndQuery, APP_ORIGIN).toString();
	const window = current();
	if (window) {
		void window.loadURL(target);
		focus(window);
	} else createWindow(target);
}

/** Auto-update (updates.ts); null where this run does not update itself. */
let updates: ReturnType<typeof startUpdates> | null = null;

function buildMenu() {
	const mac = process.platform === "darwin";
	const update = updates?.state();
	const template: MenuItemConstructorOptions[] = [
		...(mac ? [{ role: "appMenu" as const }] : []),
		{
			label: "File",
			submenu: [
				{
					label: "New Window",
					accelerator: "CmdOrCtrl+N",
					click: () => createWindow(),
				},
				{
					label: "Continue a Local Session…",
					accelerator: "CmdOrCtrl+Shift+L",
					click: () => openInApp("/?settings=import"),
				},
				...(updates && update
					? [
							{ type: "separator" as const },
							{
								label: updateMenuLabel(update),
								enabled:
									update.kind !== "checking" && update.kind !== "downloading",
								click: () => updates?.menuAction(),
							},
						]
					: []),
				{ type: "separator" },
				mac ? { role: "close" } : { role: "quit" },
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
			],
		},
	];
	Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---- start -----------------------------------------------------------------

app.on("window-all-closed", () => {
	if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => {
	if (!BrowserWindow.getAllWindows().length) createWindow();
});

void app.whenReady().then(() => {
	// A monitor unplugged or rescaled: every window stays reachable.
	const recheck = () => {
		for (const window of BrowserWindow.getAllWindows())
			keepWindowOnScreen(window);
	};
	screen.on("display-removed", recheck);
	screen.on("display-metrics-changed", recheck);
	// git and gh as the user's terminal finds them (the hand-off pushes with them).
	fixShellPath();
	app.userAgentFallback = `${app.userAgentFallback} ${DESKTOP_USER_AGENT_PRODUCT}/${APP_VERSION}`;
	session.defaultSession.setPermissionRequestHandler(
		(contents, permission, callback, details) =>
			callback(
				allowPermission(
					permission,
					details.requestingUrl ?? contents?.getURL(),
				),
			),
	);
	session.defaultSession.setPermissionCheckHandler(
		(_contents, permission, origin) => allowPermission(permission, origin),
	);
	registerBridge();
	// Local chats: this computer runs its paired user's local chats.
	const local = startLocalChats({
		userData: app.getPath("userData"),
		appOrigin: APP_ORIGIN,
		appVersion: APP_VERSION,
		fromApp,
		isAppUrl: (url) => appOriginFrom(url) === APP_ORIGIN,
		report: reportAppEvent,
	});
	app.on("before-quit", () => local.stop());
	if (
		updatesEnabled({
			packaged: app.isPackaged,
			env: process.env,
			platform: process.platform,
		})
	)
		updates = startUpdates({
			updater: autoUpdater,
			onState: () => buildMenu(),
			report: reportAppEvent,
			// Another feed (a staging channel; the update test).
			...(process.env.YTIMESY_UPDATE_URL
				? { feedUrl: process.env.YTIMESY_UPDATE_URL }
				: {}),
		});
	buildMenu();
	const link =
		pendingLink ??
		process.argv.find((value) => value.startsWith(`${PROTOCOL}:`));
	pendingLink = null;
	const target = link ? deepLinkTarget(link, APP_ORIGIN) : null;
	createWindow(target ?? APP_ORIGIN);
});
