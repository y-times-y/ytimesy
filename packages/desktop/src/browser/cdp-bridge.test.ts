import { EventEmitter } from "node:events";
import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
	type BridgeDebugger,
	bridgeMethodVerdict,
	type CdpBridge,
	startCdpBridge,
} from "./cdp-bridge.ts";

/** A debugger that records commands and answers from a table, and can emit page events. */
class FakeDebugger extends EventEmitter implements BridgeDebugger {
	sent: { method: string; params: unknown }[] = [];
	answers = new Map<string, unknown>();
	async sendCommand(method: string, params?: unknown) {
		this.sent.push({ method, params });
		if (method === "Throws.now") throw new Error("boom");
		return this.answers.get(method) ?? {};
	}
	page(method: string, params: unknown, sessionId = "") {
		this.emit("message", {}, method, params, sessionId);
	}
}

/** What reached the page, without the focus emulation the bridge sets itself on attach. */
const pageCalls = (d: FakeDebugger) =>
	d.sent.filter((s) => s.method !== "Emulation.setFocusEmulationEnabled");

const open: CdpBridge[] = [];
afterEach(async () => {
	for (const bridge of open.splice(0)) await bridge.close();
});

async function start(
	over: Partial<Parameters<typeof startCdpBridge>[0]> = {},
	debuggerFake = new FakeDebugger(),
) {
	const checked: string[] = [];
	const bridge = await startCdpBridge({
		debugger: debuggerFake,
		page: { url: () => "http://127.0.0.1:1/", title: () => "T" },
		checkAddress: async (url) => {
			checked.push(url);
			return url.includes("blocked")
				? { ok: false, error: "That address is blocked." }
				: { ok: true, url };
		},
		browserVersion: { product: "Chrome/150.0.0.0", userAgent: "UA" },
		...over,
	});
	open.push(bridge);
	return { bridge, dbg: debuggerFake, checked };
}

type Reply = {
	id?: number;
	result?: Record<string, unknown>;
	error?: { code: number; message: string };
	method?: string;
	params?: Record<string, unknown>;
	sessionId?: string;
};

async function connect(url: string, headers: Record<string, string> = {}) {
	const ws = new WebSocket(url, { headers });
	const inbox: Reply[] = [];
	const waiters: ((r: Reply) => void)[] = [];
	ws.on("message", (data) => {
		const reply = JSON.parse(String(data)) as Reply;
		const waiter = waiters.shift();
		if (waiter) waiter(reply);
		else inbox.push(reply);
	});
	await new Promise<void>((resolve, reject) => {
		ws.once("open", () => resolve());
		ws.once("error", reject);
		ws.once("unexpected-response", (_req, res) =>
			reject(new Error(`HTTP ${res.statusCode}`)),
		);
	});
	let next = 0;
	const nextMessage = () =>
		new Promise<Reply>((resolve) => {
			const queued = inbox.shift();
			if (queued) resolve(queued);
			else waiters.push(resolve);
		});
	return {
		ws,
		nextMessage,
		async call(method: string, params?: unknown, sessionId?: string) {
			const id = ++next;
			ws.send(JSON.stringify({ id, method, params, sessionId }));
			for (;;) {
				const reply = await nextMessage();
				if (reply.id === id) return reply;
			}
		},
	};
}

function get(url: string, headers: Record<string, string> = {}) {
	return new Promise<{ status: number; body: string }>((resolve, reject) => {
		http
			.get(url, { headers }, (res) => {
				let body = "";
				res.on("data", (chunk) => {
					body += chunk;
				});
				res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
			})
			.on("error", reject);
	});
}

describe("the endpoint", () => {
	it("listens on 127.0.0.1 only, behind a long random token", async () => {
		const { bridge } = await start();
		const url = new URL(bridge.wsUrl);
		expect(url.hostname).toBe("127.0.0.1");
		const token = url.pathname.split("/")[1] ?? "";
		expect(token.length).toBeGreaterThanOrEqual(43); // 32 bytes, base64url
		const other = await start();
		expect(new URL(other.bridge.wsUrl).pathname.split("/")[1]).not.toBe(token);
		expect(bridge.httpUrl).toBe(`http://127.0.0.1:${url.port}/${token}`);
	});

	it("answers /json/version and /json/list under the token only", async () => {
		const { bridge } = await start();
		const version = await get(`${bridge.httpUrl}/json/version`);
		expect(version.status).toBe(200);
		const parsed = JSON.parse(version.body) as Record<string, string>;
		expect(parsed.Browser).toBe("Chrome/150.0.0.0");
		expect(parsed.webSocketDebuggerUrl).toBe(bridge.wsUrl);
		const list = JSON.parse(
			(await get(`${bridge.httpUrl}/json/list`)).body,
		) as { id: string; type: string; url: string }[];
		expect(list).toHaveLength(1);
		expect(list[0]?.type).toBe("page");
		const port = new URL(bridge.wsUrl).port;
		expect((await get(`http://127.0.0.1:${port}/json/version`)).status).toBe(
			404,
		);
		expect(
			(await get(`http://127.0.0.1:${port}/wrong/json/version`)).status,
		).toBe(404);
	});

	it("refuses a wrong Host header (DNS rebinding)", async () => {
		const { bridge } = await start();
		const rebound = await get(`${bridge.httpUrl}/json/version`, {
			host: "evil.example:80",
		});
		expect(rebound.status).toBe(403);
		await expect(
			connect(bridge.wsUrl, { host: "evil.example" }),
		).rejects.toThrow(/403/);
	});

	it("refuses any request that has an Origin header (a web page)", async () => {
		const { bridge } = await start();
		await expect(
			connect(bridge.wsUrl, { origin: "http://evil.example" }),
		).rejects.toThrow(/403/);
		await expect(connect(bridge.wsUrl, { origin: "null" })).rejects.toThrow(
			/403/,
		);
		const http = await get(`${bridge.httpUrl}/json/version`, {
			origin: "http://evil.example",
		});
		expect(http.status).toBe(403);
	});

	it("refuses a wrong token", async () => {
		const { bridge } = await start();
		const bad = bridge.wsUrl.replace(/\/[^/]+\/devtools/, "/AAAA/devtools");
		await expect(connect(bad)).rejects.toThrow(/404/);
	});

	it("allows one connection at a time and takes the next after it closes", async () => {
		const { bridge } = await start();
		const first = await connect(bridge.wsUrl);
		await expect(connect(bridge.wsUrl)).rejects.toThrow(/409/);
		first.ws.close();
		await new Promise((r) => first.ws.once("close", r));
		await new Promise((r) => setTimeout(r, 30));
		const second = await connect(bridge.wsUrl);
		expect((await second.call("Browser.getVersion")).result?.product).toBe(
			"Chrome/150.0.0.0",
		);
		second.ws.close();
	});
});

describe("the handshake", () => {
	it("shows exactly one page target and one session", async () => {
		const { bridge, dbg } = await start();
		const c = await connect(bridge.wsUrl);
		const targets = (await c.call("Target.getTargets")).result as {
			targetInfos: { targetId: string; type: string; attached: boolean }[];
		};
		expect(targets.targetInfos).toHaveLength(1);
		const targetId = targets.targetInfos[0]?.targetId ?? "";
		expect(targets.targetInfos[0]?.type).toBe("page");
		const attached = await c.call("Target.attachToTarget", {
			targetId,
			flatten: true,
		});
		const sessionId = String(attached.result?.sessionId);
		expect(sessionId.length).toBeGreaterThan(8);
		// A second attach to the same target reuses the single session.
		const again = await c.call("Target.attachToTarget", { targetId });
		expect(again.result?.sessionId).toBe(sessionId);
		const info = await c.call("Target.getTargetInfo", { targetId });
		expect((info.result?.targetInfo as { url: string } | undefined)?.url).toBe(
			"http://127.0.0.1:1/",
		);
		// A made-up target is not there.
		const unknown = await c.call("Target.attachToTarget", { targetId: "x" });
		expect(unknown.error?.message).toMatch(/No target/i);
		expect(pageCalls(dbg)).toHaveLength(0); // none of the above reached the page
		c.ws.close();
	});

	it("answers the browser-level calls itself", async () => {
		const { bridge, dbg } = await start();
		const c = await connect(bridge.wsUrl);
		const v = await c.call("Browser.getVersion");
		expect(v.result).toMatchObject({
			product: "Chrome/150.0.0.0",
			userAgent: "UA",
			protocolVersion: "1.3",
		});
		expect((await c.call("Target.setAutoAttach", {})).result).toEqual({});
		expect(
			(await c.call("Target.setDiscoverTargets", { discover: true })).result,
		).toEqual({});
		expect(
			(await c.call("Target.activateTarget", { targetId: "x" })).result,
		).toEqual({});
		expect((await c.call("Browser.close")).error).toBeTruthy();
		expect(
			(await c.call("Target.createTarget", { url: "about:blank" })).error
				?.message,
		).toMatch(/one page/i);
		expect((await c.call("Target.closeTarget", {})).error).toBeTruthy();
		expect(dbg.sent).toHaveLength(0);
		c.ws.close();
	});

	it("refuses page commands before a session is attached", async () => {
		const { bridge, dbg } = await start();
		const c = await connect(bridge.wsUrl);
		const r = await c.call("Runtime.evaluate", { expression: "1" });
		expect(r.error?.message).toMatch(/session/i);
		const wrong = await c.call("Runtime.evaluate", { expression: "1" }, "nope");
		expect(wrong.error?.message).toMatch(/Session with given id not found/);
		expect(dbg.sent).toHaveLength(0);
		c.ws.close();
	});

	it("detaching ends the session", async () => {
		const { bridge } = await start();
		const c = await connect(bridge.wsUrl);
		const t = (await c.call("Target.getTargets")).result as {
			targetInfos: { targetId: string }[];
		};
		const targetId = t.targetInfos[0]?.targetId ?? "";
		const sessionId = String(
			(await c.call("Target.attachToTarget", { targetId, flatten: true }))
				.result?.sessionId,
		);
		await c.call("Target.detachFromTarget", { sessionId });
		const r = await c.call("Page.enable", {}, sessionId);
		expect(r.error?.message).toMatch(/Session with given id not found/);
		c.ws.close();
	});
});

async function attached(over: Parameters<typeof start>[0] = {}) {
	const s = await start(over);
	const c = await connect(s.bridge.wsUrl);
	const t = (await c.call("Target.getTargets")).result as {
		targetInfos: { targetId: string }[];
	};
	const sessionId = String(
		(
			await c.call("Target.attachToTarget", {
				targetId: t.targetInfos[0]?.targetId,
				flatten: true,
			})
		).result?.sessionId,
	);
	return { ...s, c, sessionId };
}

describe("forwarding", () => {
	it("sends allowed commands to the page's debugger and returns the answer", async () => {
		const { c, dbg, sessionId } = await attached();
		dbg.answers.set("Runtime.evaluate", { result: { value: 42 } });
		const r = await c.call(
			"Runtime.evaluate",
			{ expression: "6*7" },
			sessionId,
		);
		expect(r.result).toEqual({ result: { value: 42 } });
		expect(r.sessionId).toBe(sessionId);
		expect(dbg.sent.at(-1)).toEqual({
			method: "Runtime.evaluate",
			params: { expression: "6*7" },
		});
		for (const method of [
			"Page.captureScreenshot",
			"DOM.getDocument",
			"Input.dispatchMouseEvent",
			"Input.insertText",
			"Accessibility.getFullAXTree",
			"Network.enable",
		])
			expect((await c.call(method, {}, sessionId)).error).toBeUndefined();
		c.ws.close();
	});

	it("returns a page error as a CDP error", async () => {
		const { c, dbg, sessionId } = await attached();
		dbg.answers.delete("x");
		const r = await c.call("Throws.now", {}, sessionId);
		// Not in an allowed domain, so it is refused before it throws.
		expect(r.error?.message).toMatch(/not available/i);
		dbg.sendCommand = async () => {
			throw new Error("Cannot find context");
		};
		const e = await c.call("Runtime.evaluate", {}, sessionId);
		expect(e.error?.message).toMatch(/Cannot find context/);
		c.ws.close();
	});

	it("passes page events to the client with the session id", async () => {
		const { c, dbg, sessionId } = await attached();
		dbg.page("Page.loadEventFired", { timestamp: 1 });
		const event = await c.nextMessage();
		expect(event).toMatchObject({
			method: "Page.loadEventFired",
			params: { timestamp: 1 },
			sessionId,
		});
		// A child target's event (another session in the page) is not passed on.
		dbg.page("Runtime.consoleAPICalled", { type: "log" }, "child");
		dbg.page("Page.frameNavigated", { n: 2 });
		expect((await c.nextMessage()).method).toBe("Page.frameNavigated");
		c.ws.close();
	});
});

describe("what the bridge blocks", () => {
	it("routes Page.navigate through the address policy, with the checked address", async () => {
		const { c, dbg, sessionId, checked } = await attached();
		dbg.answers.set("Page.navigate", { frameId: "f", loaderId: "l" });
		const ok = await c.call(
			"Page.navigate",
			{ url: "http://127.0.0.1:5/page" },
			sessionId,
		);
		expect(ok.result).toEqual({ frameId: "f", loaderId: "l" });
		expect(checked).toEqual(["http://127.0.0.1:5/page"]);
		const refused = await c.call(
			"Page.navigate",
			{ url: "http://blocked.example/" },
			sessionId,
		);
		expect(refused.error?.message).toMatch(/blocked/);
		expect(dbg.sent.filter((s) => s.method === "Page.navigate")).toHaveLength(
			1,
		);
		const noUrl = await c.call("Page.navigate", {}, sessionId);
		expect(noUrl.error).toBeTruthy();
		c.ws.close();
	});

	it("refuses requests that would get around the address policy or read more than the page", async () => {
		const { c, dbg, sessionId } = await attached();
		for (const method of [
			"Target.createTarget",
			"Fetch.enable",
			"Fetch.continueRequest",
			"Network.setRequestInterception",
			"Network.setExtraHTTPHeaders",
			"Network.getAllCookies",
			"Network.getCookies",
			"Network.setCookie",
			"Network.clearBrowserCookies",
			"Network.loadNetworkResource",
			"Storage.getCookies",
			"Browser.grantPermissions",
			"Browser.setDownloadBehavior",
			"Page.setDownloadBehavior",
			"Page.setBypassCSP",
			"Page.setInterceptFileChooserDialog",
			"DOM.setFileInputFiles",
			"Input.dispatchDragEvent",
			"Security.setIgnoreCertificateErrors",
			"IO.read",
			"SystemInfo.getInfo",
			"Emulation.setGeolocationOverride",
			"Emulation.setUserAgentOverride",
			"Page.close",
			"Page.crash",
		]) {
			const r = await c.call(method, {}, sessionId);
			expect(r.error, method).toBeTruthy();
		}
		expect(pageCalls(dbg)).toHaveLength(0);
		c.ws.close();
	});

	it("keeps the verdict table readable", () => {
		expect(bridgeMethodVerdict("Page.navigate")).toBe("navigate");
		expect(bridgeMethodVerdict("Runtime.evaluate")).toBe("forward");
		expect(bridgeMethodVerdict("Page.bringToFront")).toBe("ignore");
		expect(bridgeMethodVerdict("Fetch.enable")).toBe("block");
		expect(bridgeMethodVerdict("Whatever.new")).toBe("block");
	});

	it("caps the commands of one connection", async () => {
		const { c, sessionId } = await attached({ maxCommands: 5 });
		let last: Reply = {};
		for (let i = 0; i < 6; i++)
			last = await c.call("Runtime.evaluate", {}, sessionId);
		expect(last.error?.message).toMatch(/too many/i);
		c.ws.close();
	});

	it("drops a malformed frame without dying", async () => {
		const { bridge } = await start();
		const c = await connect(bridge.wsUrl);
		c.ws.send("not json");
		c.ws.send(JSON.stringify({ id: "x" }));
		expect((await c.call("Browser.getVersion")).result).toBeTruthy();
		c.ws.close();
	});
});

describe("cleanup", () => {
	it("close() ends the connection, frees the port and undoes what the client enabled", async () => {
		const { bridge, c, dbg, sessionId } = await attached();
		await c.call("Network.enable", {}, sessionId);
		await c.call("Page.enable", {}, sessionId);
		await c.call(
			"Emulation.setDeviceMetricsOverride",
			{ width: 1, height: 1, deviceScaleFactor: 1, mobile: false },
			sessionId,
		);
		const closed = new Promise((r) => c.ws.once("close", r));
		await bridge.close();
		await closed;
		const methods = dbg.sent.map((s) => s.method);
		expect(methods).toContain("Emulation.clearDeviceMetricsOverride");
		expect(methods).toContain("Network.disable");
		expect(methods).toContain("Page.disable");
		expect(dbg.listenerCount("message")).toBe(0);
		await expect(get(`${bridge.httpUrl}/json/version`)).rejects.toThrow();
		await bridge.close(); // twice is fine
	});

	it("a dropped client lets the next one in, and removes its listener", async () => {
		const { bridge, dbg } = await start();
		const first = await connect(bridge.wsUrl);
		first.ws.terminate();
		await new Promise((r) => setTimeout(r, 50));
		expect(dbg.listenerCount("message")).toBe(0);
		const second = await connect(bridge.wsUrl);
		second.ws.close();
	});

	it("never touches anything but the debugger it was given", async () => {
		const mine = new FakeDebugger();
		const theirs = new FakeDebugger();
		const { bridge } = await start({}, mine);
		const c = await connect(bridge.wsUrl);
		const t = (await c.call("Target.getTargets")).result as {
			targetInfos: { targetId: string }[];
		};
		const sid = String(
			(
				await c.call("Target.attachToTarget", {
					targetId: t.targetInfos[0]?.targetId,
				})
			).result?.sessionId,
		);
		await c.call("Runtime.evaluate", {}, sid);
		expect(pageCalls(mine)).toHaveLength(1);
		expect(theirs.sent).toHaveLength(0);
		c.ws.close();
	});
});
