import { afterEach, describe, expect, it, vi } from "vitest";
import { parseModManifest, type WebModManifest } from "#/domain/mod-manifest";
import {
	createModRuntime,
	LOAD_TIMEOUT_MS,
	type ModServices,
} from "./mod-runtime";

function manifest(extra: Record<string, unknown>): WebModManifest {
	const parsed = parseModManifest({
		id: "demo",
		name: "Demo",
		version: "1.0.0",
		api: 1,
		main: "main.js",
		slots: [{ type: "status.item", id: "s", title: "S" }],
		...extra,
	});
	if (!parsed.ok || parsed.manifest.kind !== "mod") throw new Error("bad");
	return parsed.manifest;
}

function setup(extra: Record<string, unknown> = {}) {
	let clock = 1000;
	const services: ModServices = {
		readChat: vi.fn(() => ({
			chatId: "c1",
			title: "Chat",
			messages: [],
			tools: [],
		})),
		insert: vi.fn(() => true),
		send: vi.fn(async () => true),
		allowHost: vi.fn(async () => true),
		fetch: vi.fn(async () => ({ status: 200, text: "ok" })),
		storage: { get: vi.fn(() => "v"), set: vi.fn(), remove: vi.fn() },
		setStatus: vi.fn(),
		loaded: vi.fn(),
		crashed: vi.fn(),
	};
	const runtime = createModRuntime(services, () => clock);
	const frame = { postMessage: vi.fn() };
	runtime.register(frame, {
		folder: "demo",
		manifest: manifest(extra),
		kind: "logic",
	});
	const replies = () =>
		frame.postMessage.mock.calls.map(([message]) => message);
	return {
		runtime,
		services,
		frame,
		replies,
		tick: (ms: number) => {
			clock += ms;
		},
	};
}

describe("the mod runtime in the hidden probe window", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("answers no call a mod makes (no storage, network, send or surface), but still takes its ready", async () => {
		vi.stubGlobal("document", {
			documentElement: {
				hasAttribute: (name: string) => name === "data-probe",
			},
		});
		const { runtime, frame, replies, services } = setup({
			capabilities: ["chat.read", "chat.send", "storage"],
		});
		await runtime.handleMessage(frame, {
			ytimesyMod: 1,
			id: 3,
			method: "chat.send",
			params: { text: "hi" },
		});
		await runtime.handleMessage(frame, {
			ytimesyMod: 1,
			id: 4,
			method: "chat.read",
		});
		expect(replies().map((reply) => reply.error)).toEqual([
			"A preview does not run this.",
			"A preview does not run this.",
		]);
		expect(services.send).not.toHaveBeenCalled();
		expect(services.readChat).not.toHaveBeenCalled();
	});
});

describe("the mod runtime", () => {
	it("ignores messages from anything that is not a registered mod frame", async () => {
		const { runtime, services } = setup({ capabilities: ["chat.read"] });
		await runtime.handleMessage(
			{ postMessage: vi.fn() },
			{ ytimesyMod: 1, id: 1, method: "chat.read" },
		);
		expect(services.readChat).not.toHaveBeenCalled();
	});

	it("answers an allowed call through the page's services", async () => {
		const { runtime, frame, replies } = setup({ capabilities: ["chat.read"] });
		await runtime.handleMessage(frame, {
			ytimesyMod: 1,
			id: 7,
			method: "chat.read",
		});
		expect(replies()).toEqual([
			{
				ytimesyMod: 1,
				id: 7,
				result: { chatId: "c1", title: "Chat", messages: [], tools: [] },
			},
		]);
	});

	it("refuses a call outside the mod's capabilities, and the service is never reached", async () => {
		const { runtime, frame, replies, services } = setup();
		await runtime.handleMessage(frame, {
			ytimesyMod: 1,
			id: 2,
			method: "chat.send",
			params: { text: "hi" },
		});
		expect(replies()).toEqual([
			{ ytimesyMod: 1, id: 2, error: 'this mod did not ask for "chat.send"' },
		]);
		expect(services.send).not.toHaveBeenCalled();
	});

	it("sends only after the person confirms, and says when they did not", async () => {
		const { runtime, frame, replies, services } = setup({
			capabilities: ["chat.send"],
		});
		vi.mocked(services.send).mockResolvedValueOnce(false);
		await runtime.handleMessage(frame, {
			ytimesyMod: 1,
			id: 3,
			method: "chat.send",
			params: { text: "Summarize" },
		});
		expect(services.send).toHaveBeenCalledWith("Demo", "Summarize");
		expect(replies()).toEqual([
			{ ytimesyMod: 1, id: 3, result: { sent: false } },
		]);
	});

	it("asks once before a mod reaches a listed host, and refuses when the person says no", async () => {
		const { runtime, frame, replies, services } = setup({
			capabilities: ["net"],
			net: ["api.github.com"],
		});
		vi.mocked(services.allowHost).mockResolvedValueOnce(false);
		await runtime.handleMessage(frame, {
			ytimesyMod: 1,
			id: 4,
			method: "net.fetch",
			params: { url: "https://api.github.com/x" },
		});
		expect(services.fetch).not.toHaveBeenCalled();
		expect(replies()[0]).toMatchObject({
			id: 4,
			error: expect.stringMatching(/did not allow/),
		});
	});

	it("keeps each mod's storage to itself", async () => {
		const { runtime, frame, services } = setup({ capabilities: ["storage"] });
		await runtime.handleMessage(frame, {
			ytimesyMod: 1,
			id: 5,
			method: "storage.set",
			params: { key: "k", value: "v" },
		});
		expect(services.storage.set).toHaveBeenCalledWith("demo", "k", "v");
	});

	it("a crash while loading goes back at once; a loaded mod is reported once", async () => {
		const { runtime, frame, services } = setup();
		await runtime.handleMessage(frame, {
			ytimesyMod: 1,
			type: "crash",
			message: "boom",
		});
		expect(services.crashed).toHaveBeenCalledWith("demo", "Demo", "boom");
		const other = setup();
		await other.runtime.handleMessage(other.frame, {
			ytimesyMod: 1,
			type: "ready",
		});
		await other.runtime.handleMessage(other.frame, {
			ytimesyMod: 1,
			type: "ready",
		});
		expect(other.services.loaded).toHaveBeenCalledTimes(1);
	});

	it("a running mod goes back only after repeated crashes", async () => {
		const { runtime, frame, services, tick } = setup();
		await runtime.handleMessage(frame, { ytimesyMod: 1, type: "ready" });
		tick(10_000);
		await runtime.handleMessage(frame, {
			ytimesyMod: 1,
			type: "crash",
			message: "a",
		});
		tick(1000);
		await runtime.handleMessage(frame, {
			ytimesyMod: 1,
			type: "crash",
			message: "b",
		});
		expect(services.crashed).not.toHaveBeenCalled();
		tick(1000);
		await runtime.handleMessage(frame, {
			ytimesyMod: 1,
			type: "crash",
			message: "c",
		});
		expect(services.crashed).toHaveBeenCalledTimes(1);
	});

	it("a frame that never loads counts as a crash while loading", () => {
		const { runtime, services, tick } = setup();
		tick(LOAD_TIMEOUT_MS + 1);
		runtime.checkLoadTimeouts();
		expect(services.crashed).toHaveBeenCalledWith(
			"demo",
			"Demo",
			"did not finish loading",
		);
	});

	it('a frame whose one "ready" came before the page listened is asked again, and is not called crashed', async () => {
		const { runtime, services, frame, replies, tick } = setup();
		// A slow page load: the frame said "ready" to nobody. It answers when asked.
		frame.postMessage.mockImplementation((message: { type?: string }) => {
			if (message.type === "are-you-ready")
				void runtime.handleMessage(frame, { ytimesyMod: 1, type: "ready" });
		});
		tick(2000);
		runtime.checkLoadTimeouts();
		await Promise.resolve();
		expect(services.loaded).toHaveBeenCalledWith("demo");
		tick(LOAD_TIMEOUT_MS + 1);
		runtime.checkLoadTimeouts();
		expect(services.crashed).not.toHaveBeenCalled();
		// Asked only while it has not answered.
		expect(replies()).toEqual([{ ytimesyMod: 1, type: "are-you-ready" }]);
	});

	it("a loaded frame registered again (another mod was added, its own files did not change) is still loaded", async () => {
		const { runtime, services, frame, tick } = setup();
		await runtime.handleMessage(frame, { ytimesyMod: 1, type: "ready" });
		// The page re-renders with a new mod list: the same frame (same window,
		// same document, so it never says "ready" again) is registered anew.
		runtime.register(frame, {
			folder: "demo",
			manifest: manifest({}),
			kind: "logic",
		});
		tick(LOAD_TIMEOUT_MS + 1);
		runtime.checkLoadTimeouts();
		expect(services.crashed).not.toHaveBeenCalled();
	});

	it("sends turn events only to mods that list them, and a slot's event only to its mod", () => {
		const listening = setup({ events: ["turn.finished"] });
		listening.runtime.emit("turn.finished", { chatId: "c" });
		expect(listening.replies()).toEqual([
			{
				ytimesyMod: 1,
				type: "event",
				name: "turn.finished",
				data: { chatId: "c" },
			},
		]);
		const deaf = setup();
		deaf.runtime.emit("turn.finished", {});
		deaf.runtime.emit("command", { name: "x" }, "someone-else");
		expect(deaf.replies()).toEqual([]);
		deaf.runtime.emit("command", { name: "x" }, "demo");
		expect(deaf.replies()).toHaveLength(1);
	});

	it("a mod's pages hear the turn events it lists; commands and actions stay with its logic file", () => {
		const { runtime } = setup({ events: ["turn.started"] });
		const page = { postMessage: vi.fn() };
		runtime.register(page, {
			folder: "demo",
			manifest: manifest({ events: ["turn.started"] }),
			kind: "page",
		});
		runtime.emit("turn.started", { chatId: "c" });
		runtime.emit("turn.finished", { chatId: "c" });
		runtime.emit("action", { slot: "s" }, "demo");
		expect(page.postMessage.mock.calls.map(([message]) => message)).toEqual([
			{
				ytimesyMod: 1,
				type: "event",
				name: "turn.started",
				data: { chatId: "c" },
			},
		]);
	});

	it("sends the app's theme tokens to every frame, and to a frame as soon as it loads", async () => {
		const { runtime, frame } = setup();
		runtime.setTheme({ "--app-accent": "#ff00aa", "not-a-token": "x" });
		expect(frame.postMessage).toHaveBeenLastCalledWith(
			{
				ytimesyMod: 1,
				type: "theme",
				scheme: "dark",
				tokens: { "--app-accent": "#ff00aa" },
			},
			"*",
		);
		const late = { postMessage: vi.fn() };
		runtime.register(late, {
			folder: "late",
			manifest: manifest({}),
			kind: "page",
		});
		await runtime.handleMessage(late, { ytimesyMod: 1, type: "ready" });
		expect(late.postMessage).toHaveBeenCalledWith(
			{
				ytimesyMod: 1,
				type: "theme",
				scheme: "dark",
				tokens: { "--app-accent": "#ff00aa" },
			},
			"*",
		);
	});

	it("a part's frame opens threads and files only through the app, with the capability", async () => {
		const parsed = parseModManifest({
			id: "tidy",
			name: "Tidy",
			version: "1.0.0",
			api: 2,
			capabilities: ["threads.read"],
			slots: [
				{
					type: "part",
					id: "list",
					title: "Tidy",
					part: "thread-list",
					entry: "l.html",
				},
			],
		});
		if (!parsed.ok || parsed.manifest.kind !== "mod") throw new Error("bad");
		const openThread = vi.fn((id: string) => id === "c1");
		const openFile = vi.fn(() => true);
		const listThreads = vi.fn(() => [{ id: "c1", title: "One" }]);
		const listSuperAgents = vi.fn(() => [{ id: "s1", title: "web" }]);
		const { services } = setup();
		const runtime = createModRuntime({
			...services,
			openThread,
			openFile,
			listThreads,
			listSuperAgents,
		});
		const frame = { postMessage: vi.fn() };
		runtime.register(frame, {
			folder: "tidy",
			manifest: parsed.manifest,
			kind: "page",
		});
		const call = (id: number, method: string, params = {}) =>
			runtime.handleMessage(frame, { ytimesyMod: 1, id, method, params });
		await call(1, "threads.list");
		await call(2, "app.openThread", { id: "c1" });
		await call(3, "app.openThread", { id: "gone" });
		await call(4, "app.openFile", { path: "a.csv" });
		await call(5, "threads.superAgents");
		const replies = frame.postMessage.mock.calls.map(([message]) => message);
		expect(replies[4]).toMatchObject({ id: 5, result: [{ id: "s1" }] });
		expect(replies[0]).toMatchObject({ id: 1, result: [{ id: "c1" }] });
		expect(replies[1]).toMatchObject({ id: 2, result: true });
		expect(replies[2]).toMatchObject({
			id: 3,
			error: "No thread with that id.",
		});
		expect(replies[3]).toMatchObject({
			id: 4,
			error: expect.stringContaining("files.read"),
		});
		expect(openFile).not.toHaveBeenCalled();
	});

	it("tells the frame's owner about every crash, before the mod-wide decision", async () => {
		const { services } = setup();
		const runtime = createModRuntime(services);
		const frame = { postMessage: vi.fn() };
		const onCrash = vi.fn();
		runtime.register(frame, {
			folder: "demo",
			manifest: manifest({}),
			kind: "page",
			onCrash,
		});
		await runtime.handleMessage(frame, {
			ytimesyMod: 1,
			type: "crash",
			message: "boom",
		});
		expect(onCrash).toHaveBeenCalledWith("boom");
	});
});

describe("live plugin data in the mod runtime", () => {
	const mod = { capabilities: ["data.read"], data: ["pr-checks"] };
	const call = (
		runtime: ReturnType<typeof setup>["runtime"],
		frame: object,
		id: number,
		method: string,
		params: Record<string, unknown>,
	) => runtime.handleMessage(frame, { ytimesyMod: 1, id, method, params });
	function withData(
		code: () => import("#/domain/mod-data").ModDataCode | null,
	) {
		const context = setup(mod);
		const values = new Map<string, { value: unknown; at: number }>();
		context.services.data = {
			available: vi.fn(code),
			get: vi.fn(async (plugin, key) => values.get(`${plugin}/${key}`) ?? null),
			call: vi.fn(async (_plugin, name, args) => ({ name, args })),
		};
		return { ...context, values };
	}

	it("gets, calls and replays the last value on subscribe", async () => {
		const { runtime, frame, replies, values } = withData(() => null);
		values.set("pr-checks/checks", { value: { n: 3 }, at: 5 });
		await call(runtime, frame, 1, "data.get", {
			plugin: "pr-checks",
			key: "checks",
		});
		await call(runtime, frame, 2, "data.subscribe", {
			plugin: "pr-checks",
			key: "checks",
		});
		await call(runtime, frame, 3, "data.call", {
			plugin: "pr-checks",
			name: "refresh",
			args: { a: 1 },
		});
		expect(replies()).toEqual([
			{ ytimesyMod: 1, id: 1, result: { value: { n: 3 }, at: 5 } },
			{ ytimesyMod: 1, id: 2, result: { value: { n: 3 }, at: 5 } },
			{ ytimesyMod: 1, id: 3, result: { name: "refresh", args: { a: 1 } } },
		]);
	});

	it("tells a subscribed panel each new value, and when the data goes away", async () => {
		const { runtime, frame, replies } = withData(() => null);
		await call(runtime, frame, 1, "data.subscribe", {
			plugin: "pr-checks",
			key: "checks",
		});
		runtime.dataPublished("pr-checks", "checks", { value: 1, at: 9 });
		runtime.dataPublished("pr-checks", "other", { value: 2, at: 9 });
		runtime.dataPublished("pr-checks", "checks", null);
		const events = replies().filter((message) => message.type === "event");
		expect(events.map((event) => event.data)).toEqual([
			{ plugin: "pr-checks", key: "checks", data: { value: 1, at: 9 } },
			{ plugin: "pr-checks", key: "checks", code: "no-data" },
		]);
	});

	it("answers a typed code, never a hang, when the plugin is not allowed or not running", async () => {
		let code: "plugin-not-allowed" | "plugin-not-running" | null =
			"plugin-not-allowed";
		const { runtime, frame, replies } = withData(() => code);
		await call(runtime, frame, 1, "data.get", {
			plugin: "pr-checks",
			key: "checks",
		});
		await call(runtime, frame, 2, "data.call", {
			plugin: "pr-checks",
			name: "refresh",
		});
		await call(runtime, frame, 3, "data.subscribe", {
			plugin: "pr-checks",
			key: "checks",
		});
		expect(
			replies().map((reply) => [reply.id, reply.code, typeof reply.error]),
		).toEqual([
			[1, "plugin-not-allowed", "string"],
			[2, "plugin-not-allowed", "string"],
			[3, "plugin-not-allowed", "string"],
		]);
		// It becomes runnable: the subscribed panel hears the value (or no-data).
		code = null;
		await runtime.dataAvailabilityChanged();
		// It stops again: the panel hears why.
		code = "plugin-not-running";
		await runtime.dataAvailabilityChanged();
		const events = replies().filter((message) => message.type === "event");
		expect(events.map((event) => event.data.code)).toEqual([
			"no-data",
			"plugin-not-running",
		]);
	});

	it("refuses a mod that lacks the capability or does not list the plugin, and the web", async () => {
		const plain = setup({});
		await call(plain.runtime, plain.frame, 1, "data.get", {
			plugin: "pr-checks",
			key: "k",
		});
		const other = withData(() => null);
		await call(other.runtime, other.frame, 1, "data.get", {
			plugin: "evil",
			key: "k",
		});
		const web = setup(mod);
		await call(web.runtime, web.frame, 1, "data.get", {
			plugin: "pr-checks",
			key: "k",
		});
		expect(plain.replies()[0].code).toBe("no-capability");
		expect(other.replies()[0].code).toBe("plugin-not-listed");
		expect(other.services.data?.get).not.toHaveBeenCalled();
		expect(web.replies()[0]).toMatchObject({
			code: "needs-desktop",
			error: expect.stringContaining("desktop app"),
		});
	});

	it("turns a plugin's failure into plugin-error and bounds subscriptions", async () => {
		const { runtime, frame, replies, services } = withData(() => null);
		vi.mocked(services.data?.call ?? vi.fn()).mockRejectedValueOnce(
			new Error("boom"),
		);
		await call(runtime, frame, 1, "data.call", {
			plugin: "pr-checks",
			name: "refresh",
		});
		expect(replies()[0]).toMatchObject({ code: "plugin-error" });
		for (let i = 0; i < 21; i++)
			await call(runtime, frame, 10 + i, "data.subscribe", {
				plugin: "pr-checks",
				key: `k${i}`,
			});
		expect(replies().at(-1)).toMatchObject({ code: "bad-request" });
	});

	it("drops a panel's subscriptions with its frame", async () => {
		const context = withData(() => null);
		const frame2 = { postMessage: vi.fn() };
		const off = context.runtime.register(frame2, {
			folder: "demo",
			manifest: manifest(mod),
			kind: "logic",
		});
		await call(context.runtime, frame2, 1, "data.subscribe", {
			plugin: "pr-checks",
			key: "checks",
		});
		off();
		context.runtime.dataPublished("pr-checks", "checks", { value: 1, at: 1 });
		expect(
			frame2.postMessage.mock.calls.filter(
				([message]) => message.type === "event",
			),
		).toEqual([]);
	});
});

describe("a window nobody can see", () => {
	it("tells pages, and pages that load meanwhile; a mod's logic keeps working", () => {
		const { runtime, frame } = setup();
		const page = { postMessage: vi.fn() };
		const late = { postMessage: vi.fn() };
		const register = (target: typeof page, scene?: boolean) =>
			runtime.register(target, {
				folder: "demo",
				manifest: manifest({}),
				kind: "page",
				...(scene ? { scene } : {}),
			});
		register(page, true);
		runtime.setSeen(true);
		expect(page.postMessage).not.toHaveBeenCalled();
		runtime.setSeen(false);
		expect(page.postMessage.mock.calls).toEqual([
			[
				{ ytimesyMod: 1, type: "seen", seen: false, scene: true, pace: 60 },
				"*",
			],
		]);
		register(late);
		void runtime.handleMessage(late, { ytimesyMod: 1, type: "ready" });
		expect(late.postMessage).toHaveBeenCalledWith(
			{ ytimesyMod: 1, type: "seen", seen: false, scene: false },
			"*",
		);
		runtime.setSeen(true);
		expect(page.postMessage).toHaveBeenLastCalledWith(
			{ ytimesyMod: 1, type: "seen", seen: true, scene: true, pace: 60 },
			"*",
		);
		expect(frame.postMessage).not.toHaveBeenCalled();
	});
});

it("tells a scene its pace once loaded and on each change, and no other page", () => {
	const { runtime } = setup();
	const scene = { postMessage: vi.fn() };
	const game = { postMessage: vi.fn() };
	const page = {
		folder: "demo",
		manifest: manifest({}),
		kind: "page",
	} as const;
	runtime.register(scene, { ...page, scene: true });
	runtime.register(game, page);
	const paces = (target: typeof scene) =>
		target.postMessage.mock.calls.flatMap(([m]) =>
			m.type === "seen" ? [m.pace] : [],
		);
	for (const target of [scene, game])
		void runtime.handleMessage(target, { ytimesyMod: 1, type: "ready" });
	runtime.setPace(30);
	runtime.setPace(30);
	expect(paces(scene)).toEqual([60, 30]);
	expect(paces(game)).toEqual([]);
});

it("says when a page's canvases came back empty, once per message and only from its own frame", () => {
	const { runtime } = setup();
	const page = { postMessage: vi.fn() };
	const onCanvasesLost = vi.fn();
	runtime.register(page, {
		folder: "demo",
		manifest: manifest({}),
		kind: "page",
		onCanvasesLost,
	});
	void runtime.handleMessage(page, { ytimesyMod: 1, type: "canvases-lost" });
	void runtime.handleMessage({}, { ytimesyMod: 1, type: "canvases-lost" });
	expect(onCanvasesLost).toHaveBeenCalledTimes(1);
});
