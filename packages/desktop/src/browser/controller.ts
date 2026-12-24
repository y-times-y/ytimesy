/**
 * The built-in browser's Electron side: one `WebContentsView` per chat, laid
 * over the Browser panel's content area, in a session of its own. The view is
 * created on the chat's first use and destroyed when the panel closes. All
 * decisions (who may use a page, where it may go) are in service.ts and
 * security.ts; this file applies them to real Chromium pages. Nothing here is
 * run by the app's own pages, and the view never gets a preload.
 */
import dns from "node:dns/promises";
import fs from "node:fs";
import {
	BrowserWindow,
	dialog,
	type Session,
	session,
	type WebContents,
	WebContentsView,
} from "electron";
import {
	browserUrlVerdict,
	redactedUrl,
} from "../../../../src/domain/browser-url-policy.ts";
import { startCdpBridge } from "./cdp-bridge.ts";
import type { PageEvent, PageSurface } from "./page.ts";
import {
	BROWSER_PARTITION,
	browserPermissionGranted,
	browserWebPreferences,
	navigationBlockedAsApp,
	requestVerdict,
} from "./security.ts";
import {
	type BrowserHost,
	type BrowserPanelState,
	createBrowserService,
} from "./service.ts";
import { type PageTools, startPageTools } from "./tools.ts";

/** What the panel shows, pushed to the app's pages. */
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
			readonly agentActive: boolean;
			readonly userControl: boolean;
			readonly agentNavigated: boolean;
	  };

export type Bounds = {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
};

type Entry = {
	view: WebContentsView;
	page: PageSurface & { destroy(): void };
	window: BrowserWindow | null;
	loading: boolean;
	/** The panel shows it. Drawn only while its window can be seen too. */
	open: boolean;
};

/** The parts of the debugger's console and network events that are read. */
type DevtoolsParams = {
	type?: string;
	args?: { value?: unknown; description?: string }[];
	exceptionDetails?: { text?: string; exception?: { description?: string } };
	requestId?: string;
	request?: { method?: string };
	response?: { url?: string; status?: number };
};

const MAX_ADDRESS = 2048;
/** A hidden page with no running turn is closed after this long (memory). */
const IDLE_CLOSE_MS = 10 * 60_000;
/** A page's size before (or without) a panel to show it. */
const DETACHED_SIZE = { width: 1100, height: 760 } as const;

/** Debug only: appends each browser call to a file (bounded), when YTIMESY_DEBUG_BROWSER names one. */
function debugTrace(file: string | undefined) {
	if (!file) return undefined;
	let bytes = 0;
	return (entry: Record<string, unknown>) => {
		const line = `${JSON.stringify(entry)}\n`;
		bytes += line.length;
		if (bytes > 2_000_000) return;
		try {
			fs.appendFileSync(file, line);
		} catch {
			// Not written: debugging only.
		}
	};
}

export function createBrowserController(deps: {
	appOrigin: string;
	/** Sends a panel event to the app's pages (all windows; each shows its own chat). */
	push: (event: BrowserPanelEvent) => void;
	/** The browser helper's file (tools.ts browserToolsPath); null when this build has none. */
	toolsBinary?: () => string | null;
}) {
	let browserSession: Session | null = null;
	const entries = new Map<string, Entry>();
	const lastState = new Map<string, BrowserPanelState>();
	const dnsCache = new Map<string, { at: number; addresses: string[] }>();

	async function resolve(host: string): Promise<readonly string[]> {
		const cached = dnsCache.get(host);
		if (cached && Date.now() - cached.at < 60_000) return cached.addresses;
		const rows = await dns.lookup(host, { all: true, verbatim: true });
		const addresses = rows.map((row) => row.address);
		dnsCache.set(host, { at: Date.now(), addresses });
		return addresses;
	}

	let service: ReturnType<typeof createBrowserService>;
	const approvedHosts = new Set<string>();

	function sessionFor() {
		if (browserSession) return browserSession;
		const ses = session.fromPartition(BROWSER_PARTITION);
		browserSession = ses;
		ses.setPermissionRequestHandler((_contents, permission, callback) =>
			callback(browserPermissionGranted(permission)),
		);
		ses.setPermissionCheckHandler((_contents, permission) =>
			browserPermissionGranted(permission),
		);
		ses.setDevicePermissionHandler(() => false);
		// Downloads are not saved: a page cannot put a file on this computer.
		ses.on("will-download", (event) => event.preventDefault());
		ses.webRequest.onBeforeRequest(async (details, callback) => {
			let resolved: readonly string[] = [];
			try {
				const host = new URL(details.url).hostname.replace(/^\[|\]$/g, "");
				if (/^https?:|^wss?:/.test(details.url) && !/^[\d.:a-f]+$/i.test(host))
					resolved = await resolve(host).catch(() => []);
			} catch {
				// An unparsable URL is cancelled below.
			}
			const pageUrl = details.webContents?.getURL() ?? "";
			callback({
				cancel:
					requestVerdict({
						url: details.url,
						pageUrl,
						approved: approvedHosts,
						resolved,
						isMainFrame: details.resourceType === "mainFrame",
					}) === "cancel",
			});
		});
		return ses;
	}

	function emit(chatId: string) {
		const entry = entries.get(chatId);
		if (!entry || entry.view.webContents.isDestroyed()) return;
		const contents = entry.view.webContents;
		const state = lastState.get(chatId) ?? {
			agentActive: false,
			userControl: false,
			agentNavigated: false,
		};
		deps.push({
			chatId,
			kind: "state",
			url: redactedUrl(contents.getURL()) || "",
			title: contents.getTitle().slice(0, 200),
			loading: contents.isLoading(),
			canGoBack: contents.navigationHistory.canGoBack(),
			canGoForward: contents.navigationHistory.canGoForward(),
			agentActive: state.agentActive,
			userControl: state.userControl,
			agentNavigated: state.agentNavigated,
		});
	}

	const host: BrowserHost = {
		resolve,
		isAppAddress: (url) => navigationBlockedAsApp(url, deps.appOrigin),
		wantPanel: (chatId) => deps.push({ chatId, kind: "want" }),
		state: (chatId, state) => {
			lastState.set(chatId, state);
			emit(chatId);
		},
		askPrivateHost: async (hostName) => {
			const window =
				BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
			const options = {
				type: "question" as const,
				title: "Open a private-network address?",
				message: `Open ${hostName} in the browser?`,
				detail:
					"This address is on your private network. Pages and the agent could reach devices there.",
				buttons: ["Cancel", "Open"],
				defaultId: 0,
				cancelId: 0,
				noLink: true,
			};
			const { response } = window
				? await dialog.showMessageBox(window, options)
				: await dialog.showMessageBox(options);
			return response === 1;
		},
		createPage: (chatId) => createEntry(chatId).page,
		startTools: async (chatId): Promise<PageTools> => {
			const binary = deps.toolsBinary?.() ?? null;
			if (!binary)
				throw new Error("The browser tools are not part of this build.");
			const entry = entries.get(chatId);
			if (!entry || entry.view.webContents.isDestroyed())
				throw new Error("The browser page is not open.");
			const contents = entry.view.webContents;
			// A page that never loaded has no renderer yet, and its debugger would not answer.
			if (!contents.getURL()) await contents.loadURL("about:blank");
			const bridge = await startCdpBridge({
				debugger: contents.debugger,
				page: {
					url: () => contents.getURL(),
					title: () => contents.getTitle(),
				},
				// The same address policy as the agent's own open and the user's address bar.
				checkAddress: (url) => service.checkAddress(url),
				browserVersion: {
					product: `Chrome/${process.versions.chrome}`,
					userAgent: contents.getUserAgent(),
				},
			});
			try {
				return await startPageTools({
					binary,
					bridge,
					...(process.env.YTIMESY_DEBUG_BROWSER
						? { debugLog: process.env.YTIMESY_DEBUG_BROWSER }
						: {}),
				});
			} catch (error) {
				await bridge.close().catch(() => undefined);
				throw error;
			}
		},
	};
	service = createBrowserService(
		host,
		approvedHosts,
		debugTrace(process.env.YTIMESY_DEBUG_BROWSER),
	);

	/** A main-frame move the page asked for (a link, a redirect, a script): checked, then loaded here. */
	async function checkedLoad(entry: Entry, url: string) {
		if (navigationBlockedAsApp(url, deps.appOrigin)) return;
		const target = await service.checkAddress(url);
		if (!target.ok) return;
		void entry.page.load(target.url).catch(() => undefined);
	}
	function createEntry(chatId: string): Entry {
		// The session exists (and is remembered) before its first page is made.
		sessionFor();
		const view = new WebContentsView({
			webPreferences: browserWebPreferences(),
		});
		const contents = view.webContents;
		// Opaque while loading; the page paints its own background.
		view.setBackgroundColor("#ffffff");
		// Until the panel shows it, the page has a normal desktop size (the agent may use it first).
		view.setBounds({
			x: 0,
			y: 0,
			width: DETACHED_SIZE.width,
			height: DETACHED_SIZE.height,
		});
		contents.setWindowOpenHandler(({ url }) => {
			void checkedLoad(entry, url);
			return { action: "deny" };
		});
		const navigating = (event: { preventDefault(): void }, url: string) => {
			// Every main-frame move goes through the policy again, then loads here.
			event.preventDefault();
			void checkedLoad(entry, url);
		};
		contents.on("will-navigate", (event) => navigating(event, event.url));
		contents.on("will-redirect", (event) => {
			if (!event.isMainFrame) return;
			navigating(event, event.url);
		});
		contents.on("did-start-loading", () => emit(chatId));
		contents.on("did-stop-loading", () => emit(chatId));
		contents.on("did-navigate", () => emit(chatId));
		contents.on("did-navigate-in-page", () => emit(chatId));
		contents.on("page-title-updated", () => emit(chatId));
		contents.on("devtools-opened", () => contents.closeDevTools());
		contents.on("render-process-gone", () => emit(chatId));
		contents.debugger.attach("1.3");
		const listeners = new Set<(event: PageEvent) => void>();
		const methods = new Map<string, string>();
		contents.debugger.on("message", (_event, method, params) => {
			if (!listeners.size) return;
			const p = params as DevtoolsParams;
			if (method === "Runtime.consoleAPICalled")
				for (const listener of listeners)
					listener({
						kind: "console",
						type: String(p.type),
						text: (p.args ?? [])
							.map((arg) => String(arg.value ?? arg.description ?? ""))
							.join(" "),
					});
			if (method === "Runtime.exceptionThrown")
				for (const listener of listeners)
					listener({
						kind: "console",
						type: "pageerror",
						text: String(
							p.exceptionDetails?.exception?.description ??
								p.exceptionDetails?.text ??
								"",
						),
					});
			if (method === "Network.requestWillBeSent")
				methods.set(String(p.requestId), String(p.request?.method ?? "GET"));
			if (method === "Network.responseReceived")
				for (const listener of listeners)
					listener({
						kind: "request",
						url: String(p.response?.url ?? ""),
						method: methods.get(String(p.requestId)) ?? "GET",
						status: Number(p.response?.status ?? 0),
					});
		});
		const page: PageSurface & { destroy(): void } = {
			url: () => contents.getURL(),
			title: () => contents.getTitle(),
			load: (url) =>
				(navigationBlockedAsApp(url, deps.appOrigin)
					? Promise.reject(new Error("ytimesy itself does not open here."))
					: contents.loadURL(url)
				).then(
					() => undefined,
					(error: { code?: string; message?: string }) => {
						// A load replaced by a redirect or a new load is not a failure.
						if (error?.code === "ERR_ABORTED") return;
						throw new Error(
							`The page could not be loaded (${error?.code ?? error?.message ?? "error"}).`,
						);
					},
				),
			stopLoading: () => {
				if (!contents.isDestroyed()) contents.stop();
			},
			cdp: (method, params) =>
				contents.debugger.sendCommand(method, params) as Promise<never>,
			observe: (listener) => {
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
			destroy: () => {
				// Runs from timers and events too: the window, view or page may
				// already be gone (window closed, page crashed, app quitting), and
				// a throw here would surface as an uncaught exception.
				listeners.clear();
				const window = entry.window;
				entry.window = null;
				entries.delete(chatId);
				const attempt = (step: () => void) => {
					try {
						step();
					} catch {
						// Already destroyed or detached.
					}
				};
				attempt(() => {
					if (!contents.isDestroyed()) contents.debugger.detach();
				});
				attempt(() => {
					if (window && !window.isDestroyed())
						window.contentView.removeChildView(view);
				});
				attempt(() => {
					if (!contents.isDestroyed()) contents.close();
				});
			},
		};
		const entry: Entry = {
			view,
			page,
			window: null,
			loading: false,
			open: false,
		};
		entries.set(chatId, entry);
		return entry;
	}

	function entryOf(chatId: string) {
		return entries.get(chatId);
	}

	// A page nobody shows and no turn uses frees its memory after a while.
	const reaper = setInterval(() => {
		let idle: string[] = [];
		try {
			idle = service.idleChats(IDLE_CLOSE_MS);
		} catch {
			return;
		}
		for (const id of idle) {
			// One chat's failure never stops the others or escapes the timer.
			try {
				const entry = entries.get(id);
				const shown = Boolean(
					entry?.window &&
						!entry.window.isDestroyed() &&
						!entry.view.webContents.isDestroyed() &&
						entry.open,
				);
				if (shown) service.touch(id);
				else service.closePage(id);
			} catch {
				try {
					service.closePage(id);
				} catch {
					// Nothing more to free for this chat.
				}
			}
		}
	}, 60_000);
	reaper.unref?.();

	/** Minimized windows: their open page is not drawn. */
	const unseen = new WeakSet<BrowserWindow>();

	function hideEntry(entry: Entry) {
		entry.open = false;
		if (!entry.window) return;
		try {
			if (!entry.view.webContents.isDestroyed()) entry.view.setVisible(false);
		} catch {
			// The view is already destroyed.
		}
	}
	function hideOthers(window: BrowserWindow, kept?: Entry) {
		for (const entry of entries.values())
			if (entry !== kept && entry.window === window) hideEntry(entry);
	}

	return {
		service,
		/** True for a page of this browser: the app's own page guards skip it, and the bridge refuses it. */
		isBrowserContents: (contents: WebContents) =>
			browserSession !== null && contents.session === browserSession,
		/** The panel is showing this chat's page over `bounds` (the window's content pixels). */
		show(window: BrowserWindow, chatId: string, bounds: Bounds, zoom: number) {
			sessionFor();
			service.ensurePage(chatId);
			const entry = entryOf(chatId);
			if (!entry) return;
			if (entry.view.webContents.isDestroyed() || window.isDestroyed()) return;
			if (entry.window !== window) {
				try {
					if (entry.window && !entry.window.isDestroyed())
						entry.window.contentView.removeChildView(entry.view);
				} catch {
					// The old window is gone; the view moves on.
				}
				window.contentView.addChildView(entry.view);
				entry.window = window;
			}
			entry.view.setBounds({
				x: Math.round(bounds.x * zoom),
				y: Math.round(bounds.y * zoom),
				width: Math.max(0, Math.round(bounds.width * zoom)),
				height: Math.max(0, Math.round(bounds.height * zoom)),
			});
			// One page at a time: a chat left without its cleanup must not stay on top.
			hideOthers(window, entry);
			entry.open = true;
			entry.view.setVisible(!unseen.has(window));
			emit(chatId);
		},
		/** The panel is hidden (another view, another chat): the page stays, unseen. */
		hide(chatId: string) {
			const entry = entryOf(chatId);
			if (entry) hideEntry(entry);
		},
		/** The window's own page loads again or crashed: nothing in it would hide these. */
		hideIn(window: BrowserWindow) {
			hideOthers(window);
		},
		/**
		 * Whether anyone can see the window (window-seen.ts). Its open page is not
		 * drawn while it is minimized. On another desktop it stays drawn: word that
		 * the window is back comes after the window is, and the panel was empty
		 * until the page was drawn again.
		 */
		windowSeen(window: BrowserWindow, seen: boolean) {
			const drawn = seen || !window.isMinimized();
			if (drawn) unseen.delete(window);
			else unseen.add(window);
			for (const entry of entries.values())
				if (
					entry.window === window &&
					entry.open &&
					!entry.view.webContents.isDestroyed()
				)
					entry.view.setVisible(drawn);
		},
		async navigate(chatId: string, raw: string) {
			if (typeof raw !== "string" || raw.length > MAX_ADDRESS)
				throw new Error("That address is not valid.");
			service.ensurePage(chatId);
			const entry = entryOf(chatId);
			if (!entry) throw new Error("No page.");
			// The user may type a bare host: assume https, as an address bar does.
			const text = /^[a-z][a-z0-9+.-]*:/i.test(raw.trim())
				? raw.trim()
				: `https://${raw.trim()}`;
			if (navigationBlockedAsApp(text, deps.appOrigin))
				throw new Error("ytimesy itself does not open here.");
			const verdict = browserUrlVerdict(text);
			if (verdict.verdict === "block") throw new Error(verdict.reason);
			const target = await service.checkAddress(text);
			if (!target.ok) throw new Error(target.error);
			void entry.page.load(target.url).catch(() => undefined);
		},
		back(chatId: string) {
			const contents = entryOf(chatId)?.view.webContents;
			if (
				contents &&
				!contents.isDestroyed() &&
				contents.navigationHistory.canGoBack()
			)
				contents.navigationHistory.goBack();
		},
		forward(chatId: string) {
			const contents = entryOf(chatId)?.view.webContents;
			if (
				contents &&
				!contents.isDestroyed() &&
				contents.navigationHistory.canGoForward()
			)
				contents.navigationHistory.goForward();
		},
		reload(chatId: string) {
			const contents = entryOf(chatId)?.view.webContents;
			if (contents && !contents.isDestroyed()) contents.reload();
		},
		takeControl: (chatId: string) => service.takeControl(chatId),
		handBack: (chatId: string) => service.handBack(chatId),
		close: (chatId: string) => service.closePage(chatId),
		/** Sign-ins, cookies, storage and cache of the browser; the user's approvals too. */
		async clearData() {
			const ses = sessionFor();
			await ses.clearStorageData();
			await ses.clearCache();
			await ses.clearAuthCache();
			await ses.clearHostResolverCache();
			approvedHosts.clear();
		},
		closeAll() {
			clearInterval(reaper);
			for (const id of [...entries.keys()]) service.closePage(id);
		},
		/** The panel's view of a chat's page, for the first paint of the panel. */
		snapshotState: emit,
	};
}

export type BrowserController = ReturnType<typeof createBrowserController>;
