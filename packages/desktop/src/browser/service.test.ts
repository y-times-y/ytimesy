import { afterEach, describe, expect, it, vi } from "vitest";
import { BROWSER_LIMITS } from "../../../../src/domain/local-browser.ts";
import { handleWorkerBrowserMessage, workerBrowserLink } from "./link.ts";
import type { PageEvent, PageSurface } from "./page.ts";
import { type BrowserHost, createBrowserService } from "./service.ts";
import type { PageTools } from "./tools.ts";

type Sent = { method: string; params?: Record<string, unknown> };

/** A page that answers the few CDP calls the read-only inspection makes. */
function fakePage(start = "about:blank") {
	let current = start;
	const sent: Sent[] = [];
	const listeners = new Set<(event: PageEvent) => void>();
	const page: PageSurface & {
		destroy: () => void;
		sent: Sent[];
		destroyed: boolean;
		stopped: number;
		setUrl: (url: string) => void;
		loadHandler: ((url: string) => Promise<void>) | undefined;
		emit: (event: PageEvent) => void;
	} = {
		sent,
		destroyed: false,
		stopped: 0,
		stopLoading: () => {
			page.stopped++;
		},
		url: () => current,
		title: () => "Fake page",
		setUrl: (url: string) => {
			current = url;
		},
		load: async (url) => {
			if (page.loadHandler) return page.loadHandler(url);
			current = url;
		},
		loadHandler: undefined,
		observe: (listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		emit: (event) => {
			for (const listener of listeners) listener(event);
		},
		destroy: () => {
			page.destroyed = true;
		},
		cdp: (async (method: string, params?: Record<string, unknown>) => {
			sent.push({ method, ...(params ? { params } : {}) });
			if (method === "Runtime.evaluate") {
				const expression = String(params?.expression);
				if (
					expression.includes("innerText") &&
					!expression.includes("querySelector")
				)
					return { result: { value: "Hello world. Sign in below." } };
				if (expression.includes("querySelectorAll(")) {
					return {
						result: {
							value: expression.includes('"#missing"')
								? { count: 0 }
								: { count: 1, visible: true, text: "Sign in" },
						},
					};
				}
				return { result: { value: "" } };
			}
			return {};
		}) as PageSurface["cdp"],
	};
	return page;
}

/** A fake helper for one chat: records every call it is asked to make. */
function fakeTools(page: () => PageSurface | undefined) {
	const pendingRejects: ((error: Error) => void)[] = [];
	const exitCallbacks: (() => void)[] = [];
	const tools: PageTools & {
		calls: { name: string; args: Record<string, unknown> }[];
		closed: number;
		exit: () => void;
		exited: boolean;
		timeouts: (number | undefined)[];
		handler: (
			name: string,
			args: Record<string, unknown>,
			signal?: AbortSignal,
		) => Promise<{
			text: string;
			images: { data: string; mimeType: string }[];
		}>;
	} = {
		calls: [],
		closed: 0,
		exited: false,
		timeouts: [],
		exit: () => {
			tools.exited = true;
			for (const reject of pendingRejects.splice(0))
				reject(new Error("The browser helper stopped."));
			for (const callback of exitCallbacks.splice(0)) callback();
		},
		handler: async (name) => {
			if (name === "browser_screenshot")
				return {
					text: "{}",
					images: [{ data: "iVBORw0KGgo=", mimeType: "image/png" }],
				};
			return { text: JSON.stringify({ ok: true }), images: [] };
		},
		onExit(callback) {
			if (tools.exited) callback();
			else exitCallbacks.push(callback);
		},
		async call(name, args, signal, timeoutMs) {
			tools.calls.push({ name, args });
			tools.timeouts.push(timeoutMs);
			if (tools.exited)
				throw new Error("The browser tools stopped. Try again.");
			void page;
			return new Promise((resolve, reject) => {
				pendingRejects.push(reject);
				tools.handler(name, args, signal).then(resolve, reject);
			});
		},
		async close() {
			tools.closed++;
		},
	};
	return tools;
}

function host(overrides: Partial<BrowserHost> = {}) {
	const pages: ReturnType<typeof fakePage>[] = [];
	const helpers: ReturnType<typeof fakeTools>[] = [];
	const states: unknown[] = [];
	const value: BrowserHost & {
		pages: typeof pages;
		helpers: typeof helpers;
		states: unknown[];
		wanted: string[];
	} = {
		pages,
		helpers,
		states,
		wanted: [],
		createPage: () => {
			const page = fakePage();
			pages.push(page);
			return page;
		},
		startTools: async () => {
			const tools = fakeTools(() => pages[helpers.length - 1]);
			helpers.push(tools);
			return tools;
		},
		wantPanel: (chatId) => value.wanted.push(chatId),
		state: (_chatId, state) => states.push(state),
		askPrivateHost: async () => false,
		resolve: async () => ["93.184.216.34"],
		...overrides,
	};
	return value;
}

const tool = (name: string, args: Record<string, unknown> = {}) =>
	({ action: "tool", tool: name, args }) as never;
const info = tool("browser_page_info");

describe("the browser service", () => {
	it("serves only a chat whose turn is running, and only its own page", async () => {
		const h = host();
		const service = createBrowserService(h);
		const refused = await service.call("chat-a", "turn-1", info);
		expect(refused.ok).toBe(false);
		service.beginTurn("chat-a", "turn-1");
		// A different turn id for the chat is not the running turn.
		expect((await service.call("chat-a", "turn-0", info)).ok).toBe(false);
		expect((await service.call("chat-a", "turn-1", info)).ok).toBe(true);
		service.beginTurn("chat-b", "turn-9");
		await service.call("chat-b", "turn-9", info);
		expect(h.pages).toHaveLength(2);
		expect(service.page("chat-a")).not.toBe(service.page("chat-b"));
		service.endTurn("chat-a", "turn-1");
		expect((await service.call("chat-a", "turn-1", info)).ok).toBe(false);
	});

	it("creates the page on first use and destroys it on close", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		expect(service.hasPage("c")).toBe(false);
		await service.call("c", "t", info);
		expect(service.hasPage("c")).toBe(true);
		service.closePage("c");
		expect(h.pages[0]?.destroyed).toBe(true);
		expect(service.hasPage("c")).toBe(false);
	});

	it("clears the chat's state even when the page's destroy throws", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		await service.call("c", "t", info);
		const page = h.pages[0];
		if (!page) throw new Error("no page");
		page.destroy = () => {
			throw new Error("Object has been destroyed");
		};
		expect(() => service.closePage("c")).not.toThrow();
		expect(service.hasPage("c")).toBe(false);
	});

	// The owner's rule: the browser shows up only when the task needs it. A
	// call that only reads or waits (page info, inspect, a screenshot, a wait)
	// never asks for the panel; only the agent's own navigation does, once a
	// turn, and only when the page actually opened.
	it("asks the app for the panel only when the agent's navigation opens a page, once a turn", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		await service.call("c", "t", info);
		await service.call("c", "t", tool("browser_wait", { seconds: 0 }));
		await service.call("c", "t", { action: "screenshot" } as never);
		expect(h.wanted).toEqual([]);
		const opened = await service.call("c", "t", {
			action: "open",
			url: "http://localhost:5173/",
		} as never);
		expect(opened.ok).toBe(true);
		await service.call("c", "t", {
			action: "open",
			url: "http://localhost:5173/about",
		} as never);
		expect(h.wanted).toEqual(["c"]);
		// The panel's state says so, for an app that comes back to the chat.
		expect(h.states.at(-1)).toMatchObject({ agentNavigated: true });
		// A new turn that navigates asks again.
		service.endTurn("c", "t");
		expect(h.states.at(-1)).toMatchObject({
			agentActive: false,
			agentNavigated: false,
		});
		service.beginTurn("c", "t2");
		await service.call("c", "t2", info);
		expect(h.wanted).toEqual(["c"]);
		await service.call("c", "t2", {
			action: "open",
			url: "http://localhost:5173/",
		} as never);
		expect(h.wanted).toEqual(["c", "c"]);
	});

	it("does not ask for the panel when the navigation fails (no server there, a blocked address)", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		await service.call("c", "t", info);
		const page = h.pages[0];
		if (!page) throw new Error("no page");
		page.loadHandler = async () => {
			throw new Error("The page could not be loaded (ERR_CONNECTION_REFUSED).");
		};
		const refused = await service.call("c", "t", {
			action: "open",
			url: "http://localhost:5173/",
		} as never);
		expect(refused.ok).toBe(false);
		const blocked = await service.call("c", "t", {
			action: "open",
			url: "http://169.254.169.254/",
		} as never);
		expect(blocked.ok).toBe(false);
		expect(h.wanted).toEqual([]);
	});

	it("starts the helper with the turn's first page call, once, and ends it with the turn", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		expect(h.helpers).toHaveLength(0);
		await service.call("c", "t", info);
		await service.call("c", "t", tool("browser_click", { x: 1, y: 2 }));
		expect(h.helpers).toHaveLength(1);
		expect(h.helpers[0]?.calls.map((call) => call.name)).toEqual([
			"browser_page_info",
			"browser_js",
			"browser_click",
		]);
		service.endTurn("c", "t");
		expect(h.helpers[0]?.closed).toBe(1);
		// The next turn gets a helper of its own.
		service.beginTurn("c", "t2");
		await service.call("c", "t2", info);
		expect(h.helpers).toHaveLength(2);
		expect(h.helpers[1]).not.toBe(h.helpers[0]);
	});

	it("gives each chat its own helper", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("a", "ta");
		service.beginTurn("b", "tb");
		await service.call("a", "ta", info);
		await service.call("b", "tb", info);
		expect(h.helpers).toHaveLength(2);
		service.endTurn("a", "ta");
		expect(h.helpers[0]?.closed).toBe(1);
		expect(h.helpers[1]?.closed).toBe(0);
	});

	it("passes only the helper's page tools, and refuses any other name", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		for (const name of ["browser_cdp", "browser_http_get", "browser_goto", "x"])
			expect((await service.call("c", "t", tool(name))).ok, name).toBe(false);
		expect(h.helpers.flatMap((tools) => tools.calls)).toEqual([]);
		for (const name of [
			"browser_js",
			"browser_fill",
			"browser_wait_for_element",
		])
			expect((await service.call("c", "t", tool(name))).ok, name).toBe(true);
	});

	it("returns the helper's JSON, or its text", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		expect(await service.call("c", "t", info)).toEqual({
			ok: true,
			result: { ok: true, page: { url: "about:blank", title: "Fake page" } },
		});
		await service.call("c", "t", info);
		const tools = h.helpers[0] as ReturnType<typeof fakeTools>;
		tools.handler = async () => ({ text: "plain words", images: [] });
		expect(await service.call("c", "t", info)).toEqual({
			ok: true,
			result: {
				result: "plain words",
				page: { url: "about:blank", title: "Fake page" },
			},
		});
	});

	it("takes a screenshot as base64 PNG within the size cap", async () => {
		const service = createBrowserService(host());
		service.beginTurn("c", "t");
		const answer = await service.call("c", "t", { action: "screenshot" });
		expect(answer).toMatchObject({
			ok: true,
			result: { base64: "iVBORw0KGgo=" },
		});
	});

	it("shrinks and then refuses a screenshot that stays over the cap", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		await service.call("c", "t", info);
		const tools = h.helpers[0] as ReturnType<typeof fakeTools>;
		tools.handler = async () => ({
			text: "{}",
			images: [
				{
					data: "A".repeat(BROWSER_LIMITS.screenshotBytes * 2),
					mimeType: "image/png",
				},
			],
		});
		const answer = await service.call("c", "t", { action: "screenshot" });
		expect(answer.ok).toBe(false);
		const sides = tools.calls
			.filter((call) => call.name === "browser_screenshot")
			.map((call) => call.args.max_dim);
		expect(sides).toEqual([BROWSER_LIMITS.screenshotSide, 800, 500]);
	});

	it("opens public pages and this computer through the helper, refuses blocked ones without a prompt or a helper call", async () => {
		const ask = vi.fn(async () => true);
		const h = host({ askPrivateHost: ask });
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		const open = (url: string) =>
			service.call("c", "t", { action: "open", url });
		expect((await open("http://localhost:3000/")).ok).toBe(true);
		expect((await open("https://example.com/x?token=abc")).ok).toBe(true);
		const at = () => h.pages[0]?.url();
		const before = at();
		for (const url of [
			"file:///etc/passwd",
			"chrome://gpu",
			"http://169.254.169.254/latest/meta-data/",
			"http://metadata.google.internal/",
			"https://user:pw@example.com/",
		])
			expect((await open(url)).ok, url).toBe(false);
		expect(at()).toBe(before);
		expect(ask).not.toHaveBeenCalled();
		// The answer carries no query string.
		const answer = (await open("https://example.com/x?token=abc")) as {
			result: { url: string };
		};
		expect(answer.result.url).toBe("https://example.com/x");
	});

	it("blocks a public name that resolves to a metadata address", async () => {
		const h = host({ resolve: async () => ["169.254.169.254"] });
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		const answer = await service.call("c", "t", {
			action: "open",
			url: "https://rebind.example.com/",
		});
		expect(answer.ok).toBe(false);
	});

	it("asks the user once per private host and remembers a yes", async () => {
		const ask = vi.fn(async () => true);
		const service = createBrowserService(host({ askPrivateHost: ask }));
		service.beginTurn("c", "t");
		const open = (url: string) =>
			service.call("c", "t", { action: "open", url });
		expect((await open("http://192.168.1.10/")).ok).toBe(true);
		expect((await open("http://192.168.1.10/other")).ok).toBe(true);
		expect(ask).toHaveBeenCalledTimes(1);
		expect(ask).toHaveBeenCalledWith("192.168.1.10");
		expect((await open("http://192.168.1.11/")).ok).toBe(true);
		expect(ask).toHaveBeenCalledTimes(2);
	});

	it("does not open a private host the user refused", async () => {
		const service = createBrowserService(
			host({ askPrivateHost: async () => false }),
		);
		service.beginTurn("c", "t");
		const answer = await service.call("c", "t", {
			action: "open",
			url: "http://10.1.2.3/",
		});
		expect(answer.ok).toBe(false);
	});

	it("stops a page that is still loading when the user takes control, so the next helper can start", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		await service.call("c", "t", info);
		service.takeControl("c");
		expect(h.pages[0]?.stopped).toBe(1);
	});

	it("refuses calls while the user holds the page, ends the helper, and works again when handed back", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		await service.call("c", "t", info);
		service.takeControl("c");
		expect(h.helpers[0]?.closed).toBe(1);
		const refused = await service.call(
			"c",
			"t",
			tool("browser_click", { x: 1, y: 1 }),
		);
		expect(refused).toMatchObject({ ok: false });
		expect((refused as { error: string }).error).toContain("took control");
		// No helper was started for the refused call.
		expect(h.helpers).toHaveLength(1);
		expect(h.states.at(-1)).toMatchObject({ userControl: true });
		service.handBack("c");
		expect((await service.call("c", "t", info)).ok).toBe(true);
		expect(h.helpers).toHaveLength(2);
	});

	it("stops the call in flight, and the helper, when the user takes control", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		await service.call("c", "t", info);
		const tools = h.helpers[0] as ReturnType<typeof fakeTools>;
		tools.handler = () => new Promise(() => undefined);
		const slow = service.call("c", "t", tool("browser_wait_for_load"));
		await new Promise((resolve) => setTimeout(resolve, 10));
		service.takeControl("c");
		const answer = await slow;
		expect(answer).toMatchObject({ ok: false });
		expect((answer as { error: string }).error).toContain("stopped");
		expect(tools.closed).toBe(1);
	});

	it("ends the helper when the page closes", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		await service.call("c", "t", info);
		service.closePage("c");
		expect(h.helpers[0]?.closed).toBe(1);
	});

	it("a helper that cannot start is a plain error to the call, and the next call tries again", async () => {
		let attempts = 0;
		const h = host({
			startTools: async () => {
				attempts++;
				throw new Error("The browser tools are not part of this build.");
			},
		});
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		const answer = await service.call("c", "t", info);
		expect(answer).toEqual({
			ok: false,
			error: "The browser tools are not part of this build.",
		});
		await service.call("c", "t", info);
		expect(attempts).toBe(2);
	});

	it("says so when the build has no helper at all", async () => {
		const service = createBrowserService(host({ startTools: undefined }));
		service.beginTurn("c", "t");
		expect(await service.call("c", "t", info)).toMatchObject({
			ok: false,
			error: "The browser tools are not part of this build.",
		});
	});

	it("a helper that dies mid-call is a plain error, not a crash", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		await service.call("c", "t", info);
		(h.helpers[0] as ReturnType<typeof fakeTools>).handler = async () => {
			throw new Error("The browser helper stopped.");
		};
		expect(await service.call("c", "t", info)).toEqual({
			ok: false,
			error: "The browser helper stopped.",
		});
	});

	it("a helper that finishes starting after Stop is closed and not used", async () => {
		let finish: (tools: PageTools) => void = () => undefined;
		const late = fakeTools(() => undefined);
		const h = host({
			startTools: () =>
				new Promise<PageTools>((resolve) => {
					finish = resolve;
				}),
		});
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		const call = service.call("c", "t", info);
		await new Promise((resolve) => setTimeout(resolve, 10));
		service.takeControl("c");
		finish(late);
		expect((await call).ok).toBe(false);
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(late.closed).toBeGreaterThanOrEqual(1);
		expect(late.calls).toEqual([]);
	});

	it("caps the calls and the page-changing actions of one turn; reads do not count as actions", async () => {
		const service = createBrowserService(host());
		service.beginTurn("c", "t");
		let last: Awaited<ReturnType<typeof service.call>> | undefined;
		for (let index = 0; index <= BROWSER_LIMITS.actionsPerTurn; index++)
			last = await service.call(
				"c",
				"t",
				tool("browser_press", { key: "Tab" }),
			);
		expect(last?.ok).toBe(false);
		expect((last as { error: string }).error).toContain("too many");
		// A read still works (the call cap is far away), an action does not.
		expect((await service.call("c", "t", info)).ok).toBe(true);
		expect(
			(await service.call("c", "t", tool("browser_js", { expression: "1" })))
				.ok,
		).toBe(false);
		// A new turn starts counting again.
		service.beginTurn("c", "t2");
		expect(
			(await service.call("c", "t2", tool("browser_press", { key: "Tab" }))).ok,
		).toBe(true);
	});

	it("lists pages that no turn runs on and no one used for a while, for the app to free", async () => {
		const service = createBrowserService(host());
		service.beginTurn("busy", "t1");
		await service.call("busy", "t1", info);
		service.beginTurn("done", "t2");
		await service.call("done", "t2", info);
		service.endTurn("done", "t2");
		const later = Date.now() + 11 * 60_000;
		expect(service.idleChats(10 * 60_000, later)).toEqual(["done"]);
		// Using it again makes it fresh.
		service.touch("done");
		expect(service.idleChats(10 * 60_000, Date.now() + 60_000)).toEqual([]);
	});

	it("inspects an open page with the cloud tool's result shape", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		await service.call("c", "t", {
			action: "open",
			url: "http://localhost:3000/",
		});
		const page = h.pages[0] as ReturnType<typeof fakePage>;
		const pending = service.call("c", "t", {
			action: "inspect",
			url: "http://localhost:3000/",
			assertions: [
				{ selector: "#ok", visible: true, expectedText: "Sign in" },
				{ selector: "#missing", visible: true },
			],
			observeMilliseconds: 30,
		});
		await new Promise((resolve) => setTimeout(resolve, 10));
		page.emit({ kind: "console", type: "error", text: "boom" });
		page.emit({
			kind: "request",
			url: "http://localhost:3000/api?x=1",
			method: "GET",
			status: 200,
		});
		const answer = (await pending) as {
			ok: true;
			result: {
				passed: boolean;
				assertions: { passed: boolean }[];
				console: unknown[];
				network: { url: string }[];
			};
		};
		expect(answer.ok).toBe(true);
		expect(answer.result.assertions.map((entry) => entry.passed)).toEqual([
			true,
			false,
		]);
		expect(answer.result.passed).toBe(false);
		expect(answer.result.console).toEqual([{ type: "error", text: "boom" }]);
		expect(answer.result.network[0]?.url).toBe("http://localhost:3000/api");
		const wrong = await service.call("c", "t", {
			action: "inspect",
			url: "http://localhost:4000/",
			assertions: [],
			observeMilliseconds: 0,
		});
		expect(wrong.ok).toBe(false);
	});
});

describe("a browser call never hangs or lies", () => {
	const at = (url: string) => ({ action: "open", url }) as never;

	afterEach(() => {
		vi.useRealTimers();
	});

	it("says which page every tool result acted on, url without a query string and title", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		await service.call("c", "t", at("https://example.com/a?token=x"));
		const click = await service.call(
			"c",
			"t",
			tool("browser_click", { x: 1, y: 2 }),
		);
		expect(click).toEqual({
			ok: true,
			result: {
				ok: true,
				page: { url: "https://example.com/a", title: "Fake page" },
			},
		});
		const js = h.helpers[0] as ReturnType<typeof fakeTools>;
		js.handler = async () => ({ text: JSON.stringify([1, 2]), images: [] });
		expect(
			await service.call("c", "t", tool("browser_js", { expression: "x" })),
		).toEqual({
			ok: true,
			result: {
				result: [1, 2],
				page: { url: "https://example.com/a", title: "Fake page" },
			},
		});
	});

	it("open returns only after the page loaded, and names what loaded", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		const answer = await service.call("c", "t", at("http://localhost:3000/x"));
		expect(answer).toEqual({
			ok: true,
			result: {
				url: "http://localhost:3000/x",
				title: "Fake page",
				status: "loaded",
			},
		});
	});

	it("open fails loudly when the page could not load", async () => {
		const h = host({
			createPage: () => {
				const page = fakePage();
				page.loadHandler = async () => {
					throw new Error(
						"The page could not be loaded (ERR_CONNECTION_REFUSED).",
					);
				};
				h.pages.push(page);
				return page;
			},
		});
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		expect(await service.call("c", "t", at("http://localhost:9/"))).toEqual({
			ok: false,
			error: "The page could not be loaded (ERR_CONNECTION_REFUSED).",
		});
	});

	it("open fails loudly when the load finished but the page is still blank", async () => {
		const h = host({
			createPage: () => {
				const page = fakePage();
				page.loadHandler = async () => undefined;
				h.pages.push(page);
				return page;
			},
		});
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		const answer = (await service.call(
			"c",
			"t",
			at("http://localhost:3000/"),
		)) as { ok: false; error: string };
		expect(answer.ok).toBe(false);
		expect(answer.error).toMatch(/did not open/i);
	});

	it("open stops a navigation that never finishes and says so, quickly", async () => {
		vi.useFakeTimers();
		const h = host({
			createPage: () => {
				const page = fakePage();
				page.loadHandler = () => new Promise<void>(() => undefined);
				h.pages.push(page);
				return page;
			},
		});
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		const call = service.call("c", "t", at("http://localhost:3000/slow"));
		await vi.advanceTimersByTimeAsync(26_000);
		const answer = (await call) as { ok: false; error: string };
		expect(answer.ok).toBe(false);
		expect(answer.error).toMatch(/did not (open|respond|finish)/i);
		expect(h.pages[0]?.stopped).toBeGreaterThanOrEqual(1);
	});

	it("a refusal by the address policy is the call's error, with its reason", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		const answer = (await service.call(
			"c",
			"t",
			at("http://169.254.169.254/"),
		)) as { ok: false; error: string };
		expect(answer.ok).toBe(false);
		expect(answer.error.length).toBeGreaterThan(10);
		expect(h.pages[0]?.url()).toBe("about:blank");
	});

	it("a tool that never answers fails with a plain error, the helper is replaced for the next call", async () => {
		vi.useFakeTimers();
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		await service.call("c", "t", info);
		(h.helpers[0] as ReturnType<typeof fakeTools>).handler = () =>
			new Promise(() => undefined);
		const call = service.call("c", "t", tool("browser_click", { x: 1, y: 1 }));
		await vi.advanceTimersByTimeAsync(31_000);
		expect(await call).toEqual({
			ok: false,
			error: "The browser took too long to answer.",
		});
		expect(
			(h.helpers[0] as ReturnType<typeof fakeTools>).closed,
		).toBeGreaterThanOrEqual(1);
		const next = await service.call("c", "t", info);
		expect(next.ok).toBe(true);
		expect(h.helpers.length).toBe(2);
	});

	it("a wait tool may take its own length plus a margin, and no longer", async () => {
		vi.useFakeTimers();
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		await service.call("c", "t", info);
		(h.helpers[0] as ReturnType<typeof fakeTools>).handler = () =>
			new Promise((resolve) =>
				setTimeout(() => resolve({ text: '{"ok":true}', images: [] }), 24_000),
			);
		const call = service.call("c", "t", tool("browser_wait", { seconds: 24 }));
		await vi.advanceTimersByTimeAsync(25_000);
		expect((await call).ok).toBe(true);
		const tools = h.helpers[0] as ReturnType<typeof fakeTools>;
		expect(tools.timeouts.at(-1)).toBeGreaterThan(24_000);
	});

	it("a helper that exits mid-call fails the call at once and the next call starts a new helper", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		await service.call("c", "t", info);
		const first = h.helpers[0] as ReturnType<typeof fakeTools>;
		first.handler = () => new Promise(() => undefined);
		const call = service.call("c", "t", tool("browser_press", { key: "a" }));
		await new Promise((resolve) => setTimeout(resolve, 10));
		first.exit();
		expect(await call).toEqual({
			ok: false,
			error: "The browser helper stopped.",
		});
		const next = await service.call("c", "t", info);
		expect(next.ok).toBe(true);
		expect(h.helpers.length).toBe(2);
	});

	it("a helper that exits between calls is replaced by the next call", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		await service.call("c", "t", info);
		(h.helpers[0] as ReturnType<typeof fakeTools>).exit();
		expect((await service.call("c", "t", info)).ok).toBe(true);
		expect(h.helpers.length).toBe(2);
	});

	it("a helper that keeps stopping ends the browser for the turn with a plain message", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		let last: unknown;
		for (let i = 0; i < 8; i++) {
			last = await service.call("c", "t", info);
			(h.helpers.at(-1) as ReturnType<typeof fakeTools>).exit();
		}
		expect(last).toMatchObject({ ok: false });
		expect((last as { error: string }).error).toMatch(
			/stopped too many times/i,
		);
		expect(h.helpers.length).toBeLessThanOrEqual(4);
		// A new turn gets a fresh allowance.
		service.beginTurn("c", "t2");
		expect((await service.call("c", "t2", info)).ok).toBe(true);
	});

	it("two calls in flight at once run one after the other and both get an answer", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		await service.call("c", "t", info);
		const order: string[] = [];
		(h.helpers[0] as ReturnType<typeof fakeTools>).handler = async (
			name,
			args,
		) => {
			if (name === "browser_js") return { text: "null", images: [] };
			order.push(`${name}:start`);
			await new Promise((resolve) => setTimeout(resolve, 20));
			order.push(`${name}:end`);
			return { text: JSON.stringify({ ok: true, x: args.x }), images: [] };
		};
		const [a, b] = await Promise.all([
			service.call("c", "t", tool("browser_click", { x: 1, y: 1 })),
			service.call("c", "t", tool("browser_click", { x: 2, y: 2 })),
		]);
		expect(a.ok && b.ok).toBe(true);
		expect(order).toEqual([
			"browser_click:start",
			"browser_click:end",
			"browser_click:start",
			"browser_click:end",
		]);
	});

	it("a click says what was under it and warns when nothing clickable was", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		await service.call("c", "t", info);
		const tools = h.helpers[0] as ReturnType<typeof fakeTools>;
		let under = { tag: "BUTTON", id: "go", text: "Submit", clickable: true };
		tools.handler = async (name) =>
			name === "browser_js"
				? { text: JSON.stringify(under), images: [] }
				: { text: '{"ok":true}', images: [] };
		const hit = (await service.call(
			"c",
			"t",
			tool("browser_click", { x: 10, y: 20 }),
		)) as {
			ok: true;
			result: { hit: unknown; warning?: string };
		};
		expect(hit.result.hit).toMatchObject({ tag: "BUTTON", text: "Submit" });
		expect(hit.result.warning).toBeUndefined();
		under = { tag: "BODY", id: "", text: "Greeter", clickable: false };
		const miss = (await service.call(
			"c",
			"t",
			tool("browser_click", { x: 153, y: 100 }),
		)) as {
			ok: true;
			result: { warning?: string };
		};
		expect(miss.result.warning).toMatch(/nothing clickable|no button/i);
		// A probe that fails never fails the click.
		tools.handler = async (name) => {
			if (name === "browser_js") throw new Error("The browser helper stopped.");
			return { text: '{"ok":true}', images: [] };
		};
		const plain = await service.call(
			"c",
			"t",
			tool("browser_click", { x: 1, y: 1 }),
		);
		expect(plain.ok).toBe(true);
	});

	it("Stop during a hanging call answers it at once", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		await service.call("c", "t", info);
		(h.helpers[0] as ReturnType<typeof fakeTools>).handler = () =>
			new Promise(() => undefined);
		const call = service.call("c", "t", tool("browser_click", { x: 1, y: 1 }));
		await new Promise((resolve) => setTimeout(resolve, 10));
		service.takeControl("c");
		expect(await call).toEqual({
			ok: false,
			error: "The user stopped the agent's use of the browser.",
		});
	});
});

describe("the runner to main route", () => {
	function wired() {
		const h = host();
		const service = createBrowserService(h);
		const toWorker: ((message: never) => void)[] = [];
		const link = workerBrowserLink({
			post: (message) =>
				handleWorkerBrowserMessage(service, message, (reply) => {
					for (const listener of toWorker) listener(reply as never);
				}),
			onAnswer: (listener) => toWorker.push(listener as never),
		});
		return { h, service, link };
	}

	it("carries a tool call to the page and its answer back", async () => {
		const { service, link } = wired();
		const turn = link.turn("chat", "turn");
		const result = await turn.call(info);
		expect(result).toEqual({
			ok: true,
			page: { url: "about:blank", title: "Fake page" },
		});
		expect(service.hasPage("chat")).toBe(true);
		turn.end();
		await expect(turn.call(info)).rejects.toThrow(/over/);
	});

	it("turns a refusal into an Error the tool shows the model", async () => {
		const { service, link } = wired();
		const turn = link.turn("chat", "turn");
		service.takeControl("chat");
		await expect(turn.call(info)).rejects.toThrow(/took control/);
	});

	it("answers a malformed request with an error instead of hanging or crashing", async () => {
		const { service } = wired();
		const answers: unknown[] = [];
		handleWorkerBrowserMessage(
			service,
			{
				type: "browser-call",
				id: 7,
				chatId: "",
				turnId: "t",
				call: info as never,
			},
			(reply) => answers.push(reply),
		);
		service.beginTurn("c", "t");
		const unknown = await service.call("c", "t", {
			action: "teleport",
		} as never);
		expect(unknown).toMatchObject({
			ok: false,
			error: "Unknown browser request.",
		});
		expect(answers).toEqual([
			{
				type: "browser-answer",
				id: 7,
				answer: { ok: false, error: "Unknown browser request." },
			},
		]);
	});

	it("keeps two chats apart", async () => {
		const { h, link } = wired();
		const a = link.turn("chat-a", "ta");
		const b = link.turn("chat-b", "tb");
		await a.call({ action: "open", url: "http://localhost:1/" });
		await b.call({ action: "open", url: "http://localhost:2/" });
		expect(h.pages.map((page) => page.url())).toEqual([
			"http://localhost:1/",
			"http://localhost:2/",
		]);
	});

	it("rejects a call that waits longer than the route allows", async () => {
		const link = workerBrowserLink({
			post: () => undefined,
			onAnswer: () => undefined,
			timeoutMs: 20,
		});
		await expect(link.turn("c", "t").call(info)).rejects.toThrow(/too long/);
	});
});
