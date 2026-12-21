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
		const { services } = setup();
		const runtime = createModRuntime({
			...services,
			openThread,
			openFile,
			listThreads,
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
		const replies = frame.postMessage.mock.calls.map(([message]) => message);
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
