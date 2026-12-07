import { describe, expect, it, vi } from "vitest";
import { BROWSER_LIMITS } from "../../../../src/domain/local-browser.ts";
import { type PageEvent, type PageSurface, timing } from "./driver.ts";

timing.settleMs = 0;
timing.scrollMs = 0;

import { handleWorkerBrowserMessage, workerBrowserLink } from "./link.ts";
import { type BrowserHost, createBrowserService } from "./service.ts";

type Sent = { method: string; params?: Record<string, unknown> };

/** A page that answers the CDP calls the driver makes, from a tiny scripted document. */
function fakePage(start = "about:blank") {
	let current = start;
	const sent: Sent[] = [];
	const listeners = new Set<(event: PageEvent) => void>();
	const page: PageSurface & {
		destroy: () => void;
		sent: Sent[];
		destroyed: boolean;
		emit: (event: PageEvent) => void;
	} = {
		sent,
		destroyed: false,
		url: () => current,
		title: () => "Fake page",
		isLoading: () => false,
		load: async (url) => {
			current = url;
		},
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
			switch (method) {
				case "Runtime.evaluate": {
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
				case "Accessibility.getFullAXTree":
					return {
						nodes: [
							{ nodeId: "1", role: { value: "RootWebArea" } },
							{
								nodeId: "2",
								role: { value: "button" },
								name: { value: "Sign in" },
								backendDOMNodeId: 12,
							},
							{
								nodeId: "3",
								role: { value: "textbox" },
								name: { value: "Email" },
								value: { value: "secret@example.com" },
								backendDOMNodeId: 14,
							},
							{
								nodeId: "4",
								ignored: true,
								role: { value: "button" },
								name: { value: "Hidden" },
								backendDOMNodeId: 15,
							},
						],
					};
				case "DOM.getBoxModel":
					if (params?.backendNodeId === 99) throw new Error("No node");
					return { model: { content: [10, 10, 30, 10, 30, 30, 10, 30] } };
				case "DOM.resolveNode":
					return { object: { objectId: "object-1" } };
				case "Page.getLayoutMetrics":
					return {
						cssVisualViewport: { clientWidth: 1000, clientHeight: 500 },
					};
				case "Page.captureScreenshot":
					return { data: "iVBORw0KGgo=" };
				default:
					return {};
			}
		}) as PageSurface["cdp"],
	};
	return page;
}

function host(overrides: Partial<BrowserHost> = {}) {
	const pages: ReturnType<typeof fakePage>[] = [];
	const states: unknown[] = [];
	const value: BrowserHost & {
		pages: typeof pages;
		states: unknown[];
		wanted: string[];
	} = {
		pages,
		states,
		wanted: [],
		createPage: () => {
			const page = fakePage();
			pages.push(page);
			return page;
		},
		wantPanel: (chatId) => value.wanted.push(chatId),
		state: (_chatId, state) => states.push(state),
		askPrivateHost: async () => false,
		resolve: async () => ["93.184.216.34"],
		...overrides,
	};
	return value;
}

describe("the browser service", () => {
	it("serves only a chat whose turn is running, and only its own page", async () => {
		const h = host();
		const service = createBrowserService(h);
		const refused = await service.call("chat-a", "turn-1", {
			action: "snapshot",
		});
		expect(refused.ok).toBe(false);
		service.beginTurn("chat-a", "turn-1");
		// A different turn id for the chat is not the running turn.
		expect(
			(await service.call("chat-a", "turn-0", { action: "snapshot" })).ok,
		).toBe(false);
		expect(
			(await service.call("chat-a", "turn-1", { action: "snapshot" })).ok,
		).toBe(true);
		service.beginTurn("chat-b", "turn-9");
		await service.call("chat-b", "turn-9", { action: "snapshot" });
		expect(h.pages).toHaveLength(2);
		expect(service.page("chat-a")).not.toBe(service.page("chat-b"));
		service.endTurn("chat-a", "turn-1");
		expect(
			(await service.call("chat-a", "turn-1", { action: "snapshot" })).ok,
		).toBe(false);
	});

	it("creates the page on first use, asks the app to show the panel once, and destroys it on close", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		expect(service.hasPage("c")).toBe(false);
		await service.call("c", "t", { action: "snapshot" });
		await service.call("c", "t", { action: "snapshot" });
		expect(h.wanted).toEqual(["c"]);
		expect(service.hasPage("c")).toBe(true);
		service.closePage("c");
		expect(h.pages[0]?.destroyed).toBe(true);
		expect(service.hasPage("c")).toBe(false);
	});

	it("snapshots the page text and controls with stable refs and no input values", async () => {
		const service = createBrowserService(host());
		service.beginTurn("c", "t");
		const answer = await service.call("c", "t", { action: "snapshot" });
		expect(answer).toMatchObject({
			ok: true,
			result: {
				text: "Hello world. Sign in below.",
				elements: [
					{ ref: "e12", role: "button", name: "Sign in" },
					{ ref: "e14", role: "textbox", name: "Email" },
				],
			},
		});
		expect(JSON.stringify(answer)).not.toContain("secret@example.com");
	});

	it("clicks the centre of an element by ref and says so when the ref is stale", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		await service.call("c", "t", { action: "snapshot" });
		const ok = await service.call("c", "t", { action: "click", ref: "e12" });
		expect(ok.ok).toBe(true);
		const mouse = h.pages[0]?.sent.filter(
			(entry) => entry.method === "Input.dispatchMouseEvent",
		);
		expect(mouse?.map((entry) => entry.params?.type)).toEqual([
			"mouseMoved",
			"mousePressed",
			"mouseReleased",
		]);
		expect(mouse?.[1]?.params).toMatchObject({ x: 20, y: 20 });
		const stale = await service.call("c", "t", { action: "click", ref: "e99" });
		expect(stale).toMatchObject({ ok: false });
		expect((stale as { error: string }).error).toContain("snapshot");
		const bad = await service.call("c", "t", { action: "click", ref: "x1" });
		expect(bad.ok).toBe(false);
	});

	it("clicks an unseen page in script, since it paints no frames to hit-test", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		await service.call("c", "t", { action: "snapshot" });
		const page = h.pages[0] as ReturnType<typeof fakePage>;
		page.interactive = () => false;
		const answer = await service.call("c", "t", {
			action: "click",
			ref: "e12",
		});
		expect(answer.ok).toBe(true);
		const methods = page.sent.map((entry) => entry.method);
		expect(methods).toContain("Runtime.callFunctionOn");
		expect(methods).not.toContain("Input.dispatchMouseEvent");
	});

	it("types into a field by replacing its text, submits with Enter, presses keys", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		await service.call("c", "t", {
			action: "type",
			ref: "e14",
			text: "me@example.com",
			submit: true,
		});
		const methods = h.pages[0]?.sent.map((entry) => entry.method);
		expect(methods).toContain("DOM.focus");
		expect(
			h.pages[0]?.sent.find((entry) => entry.method === "Input.insertText")
				?.params,
		).toEqual({ text: "me@example.com" });
		const enters = h.pages[0]?.sent.filter(
			(entry) =>
				entry.method === "Input.dispatchKeyEvent" &&
				entry.params?.key === "Enter",
		);
		expect(enters?.length).toBe(2);
		expect(
			(await service.call("c", "t", { action: "key", key: "Escape" })).ok,
		).toBe(true);
		expect(
			(await service.call("c", "t", { action: "key", key: "Hyper+Q" })).ok,
		).toBe(false);
	});

	it("takes a screenshot as base64 PNG within the size cap", async () => {
		const service = createBrowserService(host());
		service.beginTurn("c", "t");
		const answer = await service.call("c", "t", { action: "screenshot" });
		expect(answer).toMatchObject({
			ok: true,
			result: { base64: "iVBORw0KGgo=", width: 1000, height: 500 },
		});
	});

	it("shrinks and then refuses a screenshot that stays over the cap", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		await service.call("c", "t", { action: "snapshot" });
		const page = h.pages[0] as ReturnType<typeof fakePage>;
		const original = page.cdp;
		const clips: number[] = [];
		page.cdp = (async (method: string, params?: Record<string, unknown>) => {
			if (method !== "Page.captureScreenshot") return original(method, params);
			const clip = params?.clip as { scale: number } | undefined;
			clips.push(clip?.scale ?? 0);
			return { data: "A".repeat(BROWSER_LIMITS.screenshotBytes * 2) };
		}) as PageSurface["cdp"];
		const answer = await service.call("c", "t", { action: "screenshot" });
		expect(answer.ok).toBe(false);
		expect(clips.length).toBeGreaterThan(1);
		expect(clips[1] as number).toBeLessThan(clips[0] as number);
	});

	it("opens public pages and this computer, refuses blocked ones without a prompt", async () => {
		const ask = vi.fn(async () => true);
		const h = host({ askPrivateHost: ask });
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		const open = (url: string) =>
			service.call("c", "t", { action: "open", url });
		expect((await open("http://localhost:3000/")).ok).toBe(true);
		expect((await open("https://example.com/x?token=abc")).ok).toBe(true);
		for (const url of [
			"file:///etc/passwd",
			"chrome://gpu",
			"http://169.254.169.254/latest/meta-data/",
			"http://metadata.google.internal/",
			"https://user:pw@example.com/",
		])
			expect((await open(url)).ok, url).toBe(false);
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

	it("refuses calls after the user takes control, and works again when handed back", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		await service.call("c", "t", { action: "snapshot" });
		service.takeControl("c");
		const refused = await service.call("c", "t", {
			action: "click",
			ref: "e12",
		});
		expect(refused).toMatchObject({ ok: false });
		expect((refused as { error: string }).error).toContain("took control");
		expect(h.states.at(-1)).toMatchObject({ userControl: true });
		service.handBack("c");
		expect((await service.call("c", "t", { action: "snapshot" })).ok).toBe(
			true,
		);
	});

	it("stops the call in flight when the user takes control", async () => {
		const h = host();
		const service = createBrowserService(h);
		service.beginTurn("c", "t");
		await service.call("c", "t", { action: "snapshot" });
		const page = h.pages[0] as ReturnType<typeof fakePage>;
		page.cdp = () => new Promise(() => undefined);
		const slow = service.call("c", "t", { action: "snapshot" });
		await new Promise((resolve) => setTimeout(resolve, 10));
		service.takeControl("c");
		const answer = await slow;
		expect(answer).toMatchObject({ ok: false });
		expect((answer as { error: string }).error).toContain("stopped");
	});

	it("caps the calls and the page-changing actions of one turn", async () => {
		const service = createBrowserService(host());
		service.beginTurn("c", "t");
		let last: Awaited<ReturnType<typeof service.call>> | undefined;
		for (let index = 0; index <= BROWSER_LIMITS.actionsPerTurn; index++)
			last = await service.call("c", "t", { action: "key", key: "Tab" });
		expect(last?.ok).toBe(false);
		expect((last as { error: string }).error).toContain("too many");
		// A new turn starts counting again.
		service.beginTurn("c", "t2");
		expect(
			(await service.call("c", "t2", { action: "key", key: "Tab" })).ok,
		).toBe(true);
	});

	it("lists pages that no turn runs on and no one used for a while, for the app to free", async () => {
		const service = createBrowserService(host());
		service.beginTurn("busy", "t1");
		await service.call("busy", "t1", { action: "snapshot" });
		service.beginTurn("done", "t2");
		await service.call("done", "t2", { action: "snapshot" });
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
		const result = (await turn.call({ action: "snapshot" })) as {
			elements: unknown[];
		};
		expect(result.elements).toHaveLength(2);
		expect(service.hasPage("chat")).toBe(true);
		turn.end();
		await expect(turn.call({ action: "snapshot" })).rejects.toThrow(/over/);
	});

	it("turns a refusal into an Error the tool shows the model", async () => {
		const { service, link } = wired();
		const turn = link.turn("chat", "turn");
		service.takeControl("chat");
		await expect(turn.call({ action: "snapshot" })).rejects.toThrow(
			/took control/,
		);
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
				call: { action: "snapshot" },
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
		await expect(
			link.turn("c", "t").call({ action: "snapshot" }),
		).rejects.toThrow(/too long/);
	});
});
