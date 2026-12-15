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
 * - the page tools are the helper's (tools.ts): started with the turn's first
 *   call, ended with the turn, with Stop, or with the page, and never while the
 *   user holds the page;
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
	BROWSER_ACTION_TOOLS,
	BROWSER_LIMITS,
	BROWSER_READ_TOOLS,
	type BrowserAnswer,
	type BrowserCall,
} from "../../../../src/domain/local-browser.ts";
import { inspect } from "./inspect.ts";
import type { PageSurface } from "./page.ts";
import type { PageTools } from "./tools.ts";

export interface BrowserHost {
	/** A new page for a chat (hidden until the panel shows it). */
	createPage(chatId: string): PageSurface & { destroy(): void };
	/**
	 * The agent's navigation opened a page in this chat (once a turn): the app
	 * may show the Browser tab, or only a small indicator when the person is
	 * looking at something else. A call that only reads or waits never asks:
	 * the browser shows up only when the task needs a page.
	 */
	wantPanel(chatId: string): void;
	/** Tells the panel who holds the page, and whether a turn is running. */
	state(chatId: string, state: BrowserPanelState): void;
	/**
	 * The helper for this chat's page: the loopback DevTools bridge and the
	 * process that drives the page through it. Absent: this build has none.
	 */
	startTools?(chatId: string): Promise<PageTools>;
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
	/** The running turn's agent opened a page (its navigation): the app may point at it. */
	readonly agentNavigated: boolean;
};

type Chat = {
	page: (PageSurface & { destroy(): void }) | null;
	turnId: string | null;
	calls: number;
	actions: number;
	userControl: boolean;
	/** Aborts the call in flight (Stop). */
	abort: AbortController | null;
	/** This turn's helper, once a call needed it. */
	tools: PageTools | null;
	starting: Promise<PageTools> | null;
	/** Helpers started in this turn (a helper that keeps stopping ends the browser for the turn). */
	starts: number;
	/** Calls run one at a time per chat. */
	queue: Promise<unknown>;
	/** The last time the agent or the panel used the page (epoch ms). */
	lastUsed: number;
	/** This turn already asked the app for the panel. */
	wanted: boolean;
};

const PAGE_ACTION_TOOLS = new Set<string>(BROWSER_ACTION_TOOLS);
const PAGE_READ_TOOLS = new Set<string>(BROWSER_READ_TOOLS);

/** Whether a call changes the page (it counts against the turn's action cap). */
function changesPage(call: BrowserCall) {
	return (
		call.action === "open" ||
		(call.action === "tool" && PAGE_ACTION_TOOLS.has(call.tool))
	);
}

/** A tool's text: its JSON when it is JSON, else the text. */
function parsedText(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}

/** Width and height of a PNG, from its header (base64). */
function pngSize(base64: string) {
	const head = Buffer.from(base64.slice(0, 48), "base64");
	return head.length >= 24 && head.toString("ascii", 1, 4) === "PNG"
		? { width: head.readUInt32BE(16), height: head.readUInt32BE(20) }
		: { width: 0, height: 0 };
}

/** What page a result is about: the address (no query string) and the title. */
function pageOf(page: PageSurface) {
	return { url: redactedUrl(page.url()), title: page.title().slice(0, 300) };
}

/** A tool's result with the page it acted on, so a model cannot believe a stale page. */
function withPage(value: unknown, page: PageSurface) {
	const info = pageOf(page);
	if (value && typeof value === "object" && !Array.isArray(value))
		return { ...(value as Record<string, unknown>), page: info };
	return { result: value, page: info };
}

const WAIT_TOOLS: Readonly<Record<string, number>> = {
	browser_wait: 1,
	browser_wait_for_load: 15,
	browser_wait_for_element: 10,
	browser_wait_for_network_idle: 10,
};

/** How long a call may take: its own length (waits) plus a margin, never less than the default. */
export function callTimeoutMs(call: BrowserCall): number {
	if (call.action === "open" || call.action === "screenshot")
		return BROWSER_LIMITS.openTimeoutMs;
	if (call.action === "tool") {
		const fallback = WAIT_TOOLS[call.tool];
		if (fallback !== undefined) {
			const args = call.args as { seconds?: unknown; timeout?: unknown };
			const asked = Number(
				call.tool === "browser_wait" ? args.seconds : args.timeout,
			);
			const seconds =
				Number.isFinite(asked) && asked >= 0 ? Math.min(asked, 25) : fallback;
			return seconds * 1000 + BROWSER_LIMITS.waitMarginMs;
		}
	}
	return BROWSER_LIMITS.callTimeoutMs;
}

class BrowserTimeout extends Error {}

type Under = { tag: string; id: string; text: string; clickable: boolean };

/** What is at a point of the page, read just before a click. Never fails the click. */
async function elementUnder(
	tools: PageTools,
	args: Record<string, unknown>,
	signal: AbortSignal,
): Promise<Under | null> {
	const x = Number(args.x);
	const y = Number(args.y);
	if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
	try {
		const answer = await tools.call(
			"browser_js",
			{
				expression: `(() => { const e = document.elementFromPoint(${x}, ${y}); if (!e) return { tag: "none", id: "", text: "", clickable: false }; return { tag: e.tagName, id: e.id || "", text: (e.innerText || e.value || "").trim().slice(0, 40), clickable: !!e.closest('a,button,input,select,textarea,summary,label,[onclick],[role=button],[role=link],[tabindex]') || getComputedStyle(e).cursor === "pointer" }; })()`,
			},
			signal,
			5000,
		);
		const value = JSON.parse(answer.text) as Partial<Under>;
		return typeof value.tag === "string"
			? {
					tag: value.tag,
					id: String(value.id ?? ""),
					text: String(value.text ?? ""),
					clickable: value.clickable === true,
				}
			: null;
	} catch {
		return null;
	}
}

/** Loads an address in the page and returns only once it is there, or says why not. */
async function openPage(page: PageSurface, url: string, signal: AbortSignal) {
	const loading = page.load(url);
	loading.catch(() => undefined);
	let timer: NodeJS.Timeout | undefined;
	const slow = new Promise<"slow">((resolve) => {
		timer = setTimeout(() => resolve("slow"), BROWSER_LIMITS.openLoadMs);
	});
	let outcome: "loaded" | "slow";
	try {
		outcome = await Promise.race([loading.then(() => "loaded" as const), slow]);
	} finally {
		clearTimeout(timer);
	}
	signal.throwIfAborted();
	if (outcome === "slow") page.stopLoading?.();
	const at = page.url();
	if (!at || at === "about:blank")
		throw new Error(
			outcome === "slow"
				? `The page did not open: ${redactedUrl(url)} sent nothing in ${Math.round(BROWSER_LIMITS.openLoadMs / 1000)} seconds.`
				: "The page did not open: it is still blank. Check the address.",
		);
	return {
		...pageOf(page),
		status: outcome === "loaded" ? "loaded" : "stopped while loading",
	};
}

function fail(error: string): BrowserAnswer {
	return { ok: false, error };
}

export function createBrowserService(
	host: BrowserHost,
	/** Private hosts the user said yes to, until the app quits (shared with the request filter). */
	approved: Set<string> = new Set(),
	/** Debug only (YTIMESY_DEBUG_BROWSER): hears each call and what it answered, never page content beyond a short excerpt. */
	trace?: (entry: Record<string, unknown>) => void,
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
				tools: null,
				starting: null,
				starts: 0,
				queue: Promise.resolve(),
				lastUsed: Date.now(),
				wanted: false,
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
				agentNavigated:
					value.turnId !== null && value.page !== null && value.wanted,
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

	/** This turn's helper: started by the first call that needs it, replaced when it is gone. */
	async function toolsOf(chatId: string, state: Chat): Promise<PageTools> {
		if (state.tools) return state.tools;
		if (!host.startTools)
			throw new Error("The browser tools are not part of this build.");
		if (!state.starting) {
			if (state.starts >= BROWSER_LIMITS.helperStartsPerTurn)
				throw new Error(
					"The browser tools stopped too many times in this turn. Continue without the browser, or ask the user.",
				);
			state.starts++;
			state.starting = host.startTools(chatId).finally(() => {
				state.starting = null;
			});
		}
		const tools = await state.starting;
		// Stopped, taken over, or the turn ended while it started: it is not wanted.
		if (state.userControl || state.turnId === null || state.page === null) {
			await tools.close();
			throw new Error("The browser is no longer available to this turn.");
		}
		if (state.tools && state.tools !== tools) return state.tools;
		state.tools = tools;
		// A helper that ends by itself is dropped: the next call starts a new one.
		tools.onExit(() => {
			if (state.tools === tools) state.tools = null;
		});
		return tools;
	}

	/** Ends this turn's helper (and with it the bridge). */
	function closeTools(state: Chat) {
		const tools = state.tools;
		state.tools = null;
		void tools?.close().catch(() => undefined);
		void state.starting?.then((late) => late.close()).catch(() => undefined);
	}

	async function run(
		chatId: string,
		state: Chat,
		page: PageSurface,
		call: BrowserCall,
		signal: AbortSignal,
	) {
		switch (call.action) {
			case "open": {
				const target = await allowedAddress(call.url);
				if (!target.ok) throw new Error(target.error);
				// The helper (and its bridge) is up before the page loads, so the next call can drive it.
				await toolsOf(chatId, state);
				return openPage(page, target.url, signal);
			}
			case "screenshot": {
				const tools = await toolsOf(chatId, state);
				// Smaller until it fits the byte cap.
				for (const side of [BROWSER_LIMITS.screenshotSide, 800, 500]) {
					const answer = await tools.call(
						"browser_screenshot",
						{ max_dim: side },
						signal,
					);
					const image = answer.images[0];
					if (!image) throw new Error("The browser gave no picture.");
					if ((image.data.length * 3) / 4 <= BROWSER_LIMITS.screenshotBytes)
						return { base64: image.data, ...pngSize(image.data) };
				}
				throw new Error("The page is too large to capture as a screenshot.");
			}
			case "tool": {
				if (
					!PAGE_ACTION_TOOLS.has(call.tool) &&
					!PAGE_READ_TOOLS.has(call.tool)
				)
					throw new Error("Unknown browser request.");
				const tools = await toolsOf(chatId, state);
				// A click says what it landed on: "ok" alone cannot tell a hit from a miss.
				const under =
					call.tool === "browser_click"
						? await elementUnder(tools, call.args, signal)
						: null;
				const answer = await tools.call(
					call.tool,
					{ ...call.args },
					signal,
					callTimeoutMs(call) - 1000,
				);
				const parsed = withPage(parsedText(answer.text), page) as Record<
					string,
					unknown
				>;
				if (!under) return parsed;
				return {
					...parsed,
					hit: { tag: under.tag, id: under.id, text: under.text },
					...(under.clickable
						? {}
						: {
								warning: `Nothing clickable (no button, link or input) is at that point: the click landed on ${under.tag.toLowerCase()}. Check the position on a screenshot, whose pixels are page pixels.`,
							}),
				};
			}
			case "inspect":
				return inspect(page, call);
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
		if (changesPage(call)) {
			state.actions++;
			if (state.actions > BROWSER_LIMITS.actionsPerTurn)
				return fail(
					"This turn made too many browser actions. Finish with what you have.",
				);
		}
		state.lastUsed = Date.now();
		if (!state.page) state.page = host.createPage(chatId);
		publish(chatId);
		const abort = new AbortController();
		state.abort = abort;
		let timer: NodeJS.Timeout | undefined;
		const startedAt = Date.now();
		const traced = (answer: BrowserAnswer): BrowserAnswer => {
			trace?.({
				at: new Date().toISOString(),
				chat: chatId.slice(0, 8),
				turn: turnId.slice(0, 8),
				call:
					call.action === "tool"
						? `${call.tool} ${JSON.stringify(call.args).slice(0, 160)}`
						: call.action === "open"
							? `open ${redactedUrl(call.url)}`
							: call.action,
				ms: Date.now() - startedAt,
				ok: answer.ok,
				answer: answer.ok
					? JSON.stringify(answer.result, (key, value) =>
							key === "base64" ? "[image]" : value,
						)?.slice(0, 300)
					: answer.error,
				pageAfter: state.page ? redactedUrl(state.page.url()) : null,
			});
			return answer;
		};
		try {
			const result = await Promise.race([
				run(chatId, state, state.page, call, abort.signal),
				new Promise<never>((_, reject) => {
					timer = setTimeout(
						() =>
							reject(
								new BrowserTimeout("The browser took too long to answer."),
							),
						callTimeoutMs(call),
					);
					abort.signal.addEventListener("abort", () =>
						reject(
							new Error("The user stopped the agent's use of the browser."),
						),
					);
				}),
			]);
			// Only a page the agent actually opened asks for the panel (once a turn).
			if (call.action === "open" && !state.wanted && state.turnId === turnId) {
				state.wanted = true;
				host.wantPanel(chatId);
				publish(chatId);
			}
			return traced({ ok: true, result });
		} catch (error) {
			if (error instanceof BrowserTimeout) {
				// A helper that did not answer is not trusted again: the next call starts a new one.
				abort.abort();
				state.page?.stopLoading?.();
				closeTools(state);
			}
			return traced(
				fail(
					error instanceof Error
						? error.message.slice(0, 600)
						: "The browser failed.",
				),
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
			if (state.turnId !== turnId) closeTools(state);
			if (state.turnId !== turnId) state.wanted = false;
			state.turnId = turnId;
			state.starts = 0;
			state.calls = 0;
			state.actions = 0;
			publish(chatId);
		},
		endTurn(chatId: string, turnId: string) {
			const state = chats.get(chatId);
			if (!state || state.turnId !== turnId) return;
			state.turnId = null;
			state.abort?.abort();
			closeTools(state);
			publish(chatId);
		},
		/** The user pressed Stop: the agent's current call ends, and the page is theirs. */
		takeControl(chatId: string) {
			const state = chats.get(chatId);
			if (!state) return;
			state.userControl = true;
			state.abort?.abort();
			closeTools(state);
			// A navigation the agent started and the person stopped must not keep the page busy:
			// the next helper's start would wait on it.
			state.page?.stopLoading?.();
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
			closeTools(state);
			try {
				state.page?.destroy();
			} catch {
				// The page's window or view is already gone; the chat's state still clears.
			}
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
