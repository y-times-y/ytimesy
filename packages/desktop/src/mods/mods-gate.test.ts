import { describe, expect, it } from "vitest";
import { CHANNELS } from "../channels";
import { lazyMods, MODS_CHANNELS } from "./mods-gate";

type Handler = (event: unknown, value: unknown) => unknown;

function fakeIpc() {
	const handlers = new Map<string, Handler>();
	return {
		handlers,
		handle(channel: string, run: Handler) {
			if (handlers.has(channel)) throw new Error(`twice: ${channel}`);
			handlers.set(channel, run);
		},
	};
}

const fromApp = (event: unknown) => {
	if ((event as { app?: boolean }).app !== true)
		throw new Error("Not available on this page.");
};
const APP = { app: true };

function setUp(service: { name: string } | null = { name: "mods" }) {
	const ipc = fakeIpc();
	let starts = 0;
	const started: unknown[] = [];
	const gate = lazyMods({
		ipc: ipc as never,
		fromApp,
		start: async (inner) => {
			starts++;
			inner.handle(CHANNELS.modsRead, (_event, value) => ({
				read: true,
				value,
			}));
			return service;
		},
		onStarted: (value) => started.push(value),
	});
	return { ipc, gate, starts: () => starts, started };
}

describe("the desktop's mods service starts only when the page asks (customization flag)", () => {
	it("starts nothing at launch: no folder, watcher, plugin process or plugin tools", () => {
		const { ipc, gate, starts } = setUp();
		expect(starts()).toBe(0);
		expect(gate.service()).toBeNull();
		// Every channel answers, so a page's call never meets "no handler".
		expect([...ipc.handlers.keys()].sort()).toEqual([...MODS_CHANNELS].sort());
	});

	it("covers every customization channel the page can invoke", () => {
		const expected = Object.entries(CHANNELS)
			.filter(
				([key]) =>
					(key.startsWith("mods") || key.startsWith("plugins")) &&
					key !== "modsChanged" &&
					key !== "modsReview" &&
					key !== "modsData",
			)
			.map(([, channel]) => channel)
			.sort();
		expect([...MODS_CHANNELS].sort()).toEqual(expected);
	});

	it("never starts for a page that is not the app's", async () => {
		const { ipc, starts } = setUp();
		await expect(
			Promise.resolve(ipc.handlers.get(CHANNELS.modsRead)?.({}, null)),
		).rejects.toThrow("Not available on this page.");
		expect(starts()).toBe(0);
	});

	it("starts once on the app page's first call, then answers through the service", async () => {
		const { ipc, gate, starts, started } = setUp();
		const read = ipc.handlers.get(CHANNELS.modsRead);
		const [a, b] = await Promise.all([read?.(APP, 1), read?.(APP, 2)]);
		expect(a).toEqual({ read: true, value: 1 });
		expect(b).toEqual({ read: true, value: 2 });
		expect(starts()).toBe(1);
		expect(started).toEqual([{ name: "mods" }]);
		expect(gate.service()).toEqual({ name: "mods" });
		await read?.(APP, 3);
		expect(starts()).toBe(1);
	});

	it("says so when the service could not start, or has no such handler", async () => {
		const failed = setUp(null);
		await expect(
			Promise.resolve(failed.ipc.handlers.get(CHANNELS.modsRead)?.(APP, null)),
		).rejects.toThrow("Customizations are not available.");
		const { ipc } = setUp();
		await expect(
			Promise.resolve(ipc.handlers.get(CHANNELS.modsUndo)?.(APP, null)),
		).rejects.toThrow("Customizations are not available.");
	});

	it("the safe-mode shortcut never starts it: with customization off the key press does nothing", async () => {
		const { ipc, gate, starts } = setUp();
		const shortcut = ipc.handlers.get(CHANNELS.modsSafeModeShortcut);
		expect(await shortcut?.(APP, null)).toBeNull();
		expect(starts()).toBe(0);
		expect(gate.service()).toBeNull();
	});

	it("the safe-mode shortcut works once the page has started it", async () => {
		const ipc = fakeIpc();
		const toggles: string[] = [];
		lazyMods({
			ipc: ipc as never,
			fromApp,
			start: async (inner) => {
				inner.handle(CHANNELS.modsRead, () => true);
				inner.handle(CHANNELS.modsSafeModeShortcut, () => {
					toggles.push("shortcut");
					return { on: true };
				});
				return { name: "mods" };
			},
		});
		await ipc.handlers.get(CHANNELS.modsRead)?.(APP, null);
		expect(
			await ipc.handlers.get(CHANNELS.modsSafeModeShortcut)?.(APP, null),
		).toEqual({ on: true });
		expect(toggles).toEqual(["shortcut"]);
	});
});
