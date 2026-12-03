/**
 * The built-in browser's brain, in the main process: which page a chat's
 * agent may use, whether the agent or the user holds it, what a turn may do,
 * and where an address is allowed to go. Electron stays out of this file: a
 * `Host` makes pages and asks the user, so the protocol runs the same in
 * tests with a fake page.
 *
 * - one page per chat, created on that chat's first call, destroyed when the
 *   panel closes or the chat is gone;
 * - only a chat with a running turn (the runner says so) may use its page;
 * - the user can take it over: the agent's calls then fail, with a reason it
 *   can read, until the user hands it back;
 * - a turn is capped (calls and page-changing actions) and every call times out;
 * - the answer to a call is plain data; page text is data for the model.
 */

import {
	browserUrlVerdict,
	classifyAddress,
	classifyHost,
	redactedUrl,
	strictest,
} from "../../../../src/domain/browser-url-policy.ts";
import {
	BROWSER_LIMITS,
	type BrowserAnswer,
	type BrowserCall,
} from "../../../../src/domain/local-browser.ts";
import type { PageSurface } from "./driver.ts";
import * as driver from "./driver.ts";

export interface BrowserHost {
	/** A new page for a chat (hidden until the panel shows it). */
	createPage(chatId: string): PageSurface & { destroy(): void };
	/** The agent started using this chat's page: the app opens the Browser tab. */
	wantPanel(chatId: string): void;
	/** Tells the panel who holds the page, and whether a turn is running. */
	state(chatId: string, state: BrowserPanelState): void;
	/** The user's yes or no for a private-network host (asked once). */
	askPrivateHost(host: string): Promise<boolean>;
	/** The app's own address: never opened here (it would be an app page without the app's isolation). */
	isAppAddress?(url: string): boolean;
	/** Every address a host name resolves to. */
	resolve(host: string): Promise<readonly string[]>;
}

export type BrowserPanelState = {
	readonly agentActive: boolean;
	readonly userControl: boolean;
};

type Chat = {
	page: (PageSurface & { destroy(): void }) | null;
	turnId: string | null;
	calls: number;
	actions: number;
	userControl: boolean;
	/** Aborts the call in flight (Stop). */
	abort: AbortController | null;
	/** Calls run one at a time per chat. */
	queue: Promise<unknown>;
	/** The last time the agent or the panel used the page (epoch ms). */
	lastUsed: number;
};

const ACTIONS = new Set(["open", "click", "type", "key", "page"]);

function fail(error: string): BrowserAnswer {
	return { ok: false, error };
}

export function createBrowserService(
	host: BrowserHost,
	/** Private hosts the user said yes to, until the app quits (shared with the request filter). */
	approved: Set<string> = new Set(),
) {
	const chats = new Map<string, Chat>();

	const chat = (id: string): Chat => {
		let value = chats.get(id);
		if (!value) {
			value = {
				page: null,
				turnId: null,
				calls: 0,
				actions: 0,
				userControl: false,
				abort: null,
				queue: Promise.resolve(),
				lastUsed: Date.now(),
			};
			chats.set(id, value);
		}
		return value;
	};
	const publish = (id: string) => {
		const value = chats.get(id);
		if (value)
			host.state(id, {
				agentActive: value.turnId !== null && value.page !== null,
				userControl: value.userControl,
			});
	};

	/** The address policy for a page the agent or the user opens: the text, then what the name resolves to. */
	async function allowedAddress(
		raw: string,
	): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
		if (host.isAppAddress?.(raw))
			return {
				ok: false,
				error: "ytimesy itself does not open in the browser.",
			};
		const first = browserUrlVerdict(raw, approved);
		if (first.verdict === "block") return { ok: false, error: first.reason };
		const hostName = first.host;
		let kind = classifyHost(hostName);
		// A name that points inside is sorted by where it points.
		if (kind === "public") {
			let addresses: readonly string[] = [];
			try {
				addresses = await host.resolve(hostName);
			} catch {
				return {
					ok: false,
					error: "That host could not be found. Check the address.",
				};
			}
			for (const address of addresses)
				kind = strictest(kind, classifyAddress(address));
			if (kind === "blocked")
				return {
					ok: false,
					error:
						"That name points to a blocked network (link-local or metadata).",
				};
		}
		if (kind === "private" && !approved.has(hostName)) {
			if (!(await host.askPrivateHost(hostName)))
				return {
					ok: false,
					error:
						"The user did not allow the browser to open that private-network host.",
				};
			approved.add(hostName);
		}
		return { ok: true, url: first.url };
	}

	async function run(page: PageSurface, call: BrowserCall) {
		switch (call.action) {
			case "open": {
				const target = await allowedAddress(call.url);
				if (!target.ok) throw new Error(target.error);
				await page.load(target.url);
				await driver.settle(page, 4000);
				return {
					url: redactedUrl(page.url()),
					title: page.title().slice(0, 300),
					status: "loaded",
				};
			}
			case "snapshot":
				return driver.snapshot(page);
			case "screenshot":
				return driver.screenshot(page);
			case "click":
				return driver.click(page, call.ref);
			case "type":
				return driver.type(page, call.ref, call.text, call.submit === true);
			case "key":
				return driver.key(page, call.key);
			case "page":
				return driver.move(page, call);
			case "inspect":
				return driver.inspect(page, call);
			default:
				throw new Error("Unknown browser request.");
		}
	}

	async function execute(
		chatId: string,
		turnId: string,
		call: BrowserCall,
	): Promise<BrowserAnswer> {
		const state = chat(chatId);
		if (state.turnId !== turnId)
			return fail(
				"This chat is not running a turn, so it cannot use the browser.",
			);
		if (state.userControl)
			return fail(
				"The user took control of the browser. Do not use it until they hand it back; continue without it or ask them.",
			);
		state.calls++;
		if (state.calls > BROWSER_LIMITS.callsPerTurn)
			return fail(
				"This turn used the browser too many times. Finish with what you have.",
			);
		if (ACTIONS.has(call.action)) {
			state.actions++;
			if (state.actions > BROWSER_LIMITS.actionsPerTurn)
				return fail(
					"This turn made too many browser actions. Finish with what you have.",
				);
		}
		state.lastUsed = Date.now();
		const first = state.page === null;
		if (!state.page) state.page = host.createPage(chatId);
		if (first) host.wantPanel(chatId);
		publish(chatId);
		const abort = new AbortController();
		state.abort = abort;
		let timer: NodeJS.Timeout | undefined;
		try {
			const result = await Promise.race([
				run(state.page, call),
				new Promise<never>((_, reject) => {
					timer = setTimeout(
						() => reject(new Error("The browser took too long to answer.")),
						BROWSER_LIMITS.callTimeoutMs,
					);
					abort.signal.addEventListener("abort", () =>
						reject(
							new Error("The user stopped the agent's use of the browser."),
						),
					);
				}),
			]);
			return { ok: true, result };
		} catch (error) {
			return fail(
				error instanceof Error
					? error.message.slice(0, 600)
					: "The browser failed.",
			);
		} finally {
			clearTimeout(timer);
			if (state.abort === abort) state.abort = null;
		}
	}

	return {
		/** A runner turn's call. Calls of one chat run in order. */
		call(chatId: string, turnId: string, call: BrowserCall) {
			const state = chat(chatId);
			const next = state.queue.then(() => execute(chatId, turnId, call));
			state.queue = next.catch(() => undefined);
			return next;
		},
		beginTurn(chatId: string, turnId: string) {
			const state = chat(chatId);
			state.turnId = turnId;
			state.calls = 0;
			state.actions = 0;
			publish(chatId);
		},
		endTurn(chatId: string, turnId: string) {
			const state = chats.get(chatId);
			if (!state || state.turnId !== turnId) return;
			state.turnId = null;
			state.abort?.abort();
			publish(chatId);
		},
		/** The user pressed Stop: the agent's current call ends, and the page is theirs. */
		takeControl(chatId: string) {
			const state = chats.get(chatId);
			if (!state) return;
			state.userControl = true;
			state.abort?.abort();
			publish(chatId);
		},
		handBack(chatId: string) {
			const state = chats.get(chatId);
			if (!state) return;
			state.userControl = false;
			publish(chatId);
		},
		/** The page of this chat, if one exists (the panel shows it). */
		page(chatId: string) {
			return chats.get(chatId)?.page ?? null;
		},
		/** The panel creates the page on its own when the user opens it first. */
		ensurePage(chatId: string) {
			const state = chat(chatId);
			if (!state.page) state.page = host.createPage(chatId);
			publish(chatId);
			return state.page;
		},
		/** The panel closed: the page and its memory go. */
		closePage(chatId: string) {
			const state = chats.get(chatId);
			if (!state) return;
			state.abort?.abort();
			state.page?.destroy();
			state.page = null;
			state.userControl = false;
			publish(chatId);
		},
		forget(chatId: string) {
			this.closePage(chatId);
			chats.delete(chatId);
		},
		/** Checks an address the user typed in the panel with the same policy. */
		checkAddress: allowedAddress,
		hasPage: (chatId: string) => Boolean(chats.get(chatId)?.page),
		/** The panel is looking at the page (or the user used it): not idle. */
		touch(chatId: string) {
			const state = chats.get(chatId);
			if (state) state.lastUsed = Date.now();
		},
		/** Pages no turn runs on and no one used for `ms`: the app frees their memory. */
		idleChats(ms: number, now = Date.now()) {
			return [...chats.entries()]
				.filter(
					([, state]) =>
						state.page !== null &&
						state.turnId === null &&
						now - state.lastUsed >= ms,
				)
				.map(([id]) => id);
		},
		/** Test and shutdown helper. */
		chatIds: () => [...chats.keys()],
	};
}

export type BrowserService = ReturnType<typeof createBrowserService>;
