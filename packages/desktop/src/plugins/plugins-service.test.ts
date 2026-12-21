import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ModSource } from "../../../../src/domain/mod-registry";
import type { PluginHost, PluginState } from "./plugin-host";
import { createPluginsService } from "./plugins-service";

let dir = "";
afterEach(() => {
	if (dir) rmSync(dir, { recursive: true, force: true });
	dir = "";
});

function setup(manifest: Record<string, unknown> = {}) {
	dir = mkdtempSync(path.join(tmpdir(), "plugins-service-"));
	const root = path.join(dir, "mods");
	mkdirSync(path.join(root, "tests"), { recursive: true });
	writeFileSync(
		path.join(root, "tests", "plugin.js"),
		"exports.activate = () => {}",
	);
	const source: ModSource = {
		folder: "tests",
		files: {
			"mod.json": JSON.stringify({
				id: "tests",
				name: "Tests",
				version: "1.0.0",
				api: 1,
				kind: "plugin",
				node: "plugin.js",
				...manifest,
			}),
			"plugin.js": "exports.activate = () => {}",
		},
	};
	const running = new Map<string, PluginState>();
	const started: string[] = [];
	const host = {
		start: async (folder: string) => {
			started.push(folder);
			const state: PluginState = {
				state: "running",
				handlers: [],
				tools: [{ name: "run_tests", description: "", inputSchema: {} }],
			};
			running.set(folder, state);
			return state;
		},
		stop: (folder: string) => running.delete(folder),
		stopAll: () => running.clear(),
		state: (folder: string) => running.get(folder) ?? { state: "stopped" },
		tools: () =>
			[...running.keys()].map((folder) => ({
				name: `plugin_${folder}_run_tests`,
				description: "",
				inputSchema: {},
				folder,
				tool: "run_tests",
			})),
		call: async () => "",
		hook: () => undefined,
	} as unknown as PluginHost;
	let safe = false;
	const offered: string[][] = [];
	const service = createPluginsService({
		root,
		stateFile: path.join(dir, "plugins-trust.json"),
		host,
		sources: () => [source],
		safeMode: () => safe,
		off: () => new Set(),
		onTools: (tools) => offered.push(tools.map((tool) => tool.name)),
	});
	return {
		source,
		service,
		started,
		offered,
		setSafe: (on: boolean) => (safe = on),
		running,
	};
}

describe("which full-access plugins run", () => {
	it("none until the switch is on AND the plugin itself is allowed", async () => {
		const { service, started } = setup();
		await service.sync();
		await service.trust("tests", true);
		expect(started).toEqual([]);
		expect(service.views()[0]?.state).toBe("blocked");
		await service.setAllowed(true);
		expect(started).toEqual(["tests"]);
		expect(service.views()[0]).toMatchObject({
			state: "running",
			tools: ["run_tests"],
		});
	});

	it("its tools reach the chats only while it runs; revoking takes them away", async () => {
		const { service, offered } = setup();
		await service.setAllowed(true);
		await service.trust("tests", true);
		expect(offered.at(-1)).toEqual(["plugin_tests_run_tests"]);
		await service.trust("tests", false);
		expect(offered.at(-1)).toEqual([]);
	});

	it("changed code never runs without a new allowance: a rewritten plugin is stopped and blocked until it is allowed again", async () => {
		const { service, started, running, source } = setup();
		await service.setAllowed(true);
		await service.trust("tests", true);
		expect(started).toEqual(["tests"]);
		// A chat (or a pull) rewrites the plugin's file.
		source.files["plugin.js"] = "exports.activate = () => { /* changed */ }";
		await service.sync();
		expect(running.size).toBe(0);
		expect(started).toEqual(["tests"]);
		expect(service.views()[0]).toMatchObject({
			state: "blocked",
			trusted: false,
		});
		// Syncing again (any later change) still does not start it.
		await service.sync();
		expect(started).toEqual(["tests"]);
		// The person allows the new code.
		await service.trust("tests", true);
		expect(started).toEqual(["tests", "tests"]);
		expect(service.views()[0]?.state).toBe("running");
	});

	it("a plugin written and allowed in one go runs only the files as allowed: a later rewrite is blocked", async () => {
		const { service, started, source } = setup();
		await service.setAllowed(true);
		source.files["plugin.js"] = "v1";
		await service.trust("tests", true);
		source.files["plugin.js"] = "v2";
		await service.sync();
		expect(started).toEqual(["tests"]);
		expect(service.views()[0]?.state).toBe("blocked");
	});

	it("an allowance saved before files were tracked covers the files as they are now", async () => {
		const first = setup();
		const { writeFileSync: write } = await import("node:fs");
		write(
			path.join(dir, "plugins-trust.json"),
			JSON.stringify({ allowed: true, trusted: ["tests"] }),
		);
		const again = createPluginsService({
			root: path.join(dir, "mods"),
			stateFile: path.join(dir, "plugins-trust.json"),
			host: {
				start: async () => ({ state: "running", handlers: [], tools: [] }),
				stop: () => undefined,
				stopAll: () => undefined,
				state: () => ({ state: "running", handlers: [], tools: [] }),
				tools: () => [],
				call: async () => "",
				hook: () => undefined,
			} as unknown as PluginHost,
			sources: () => [first.source],
			safeMode: () => false,
			off: () => new Set(),
			onTools: () => undefined,
		});
		expect(again.views()[0]).toMatchObject({ trusted: true, state: "running" });
	});

	it("safe mode stops every plugin", async () => {
		const { service, setSafe, running } = setup();
		await service.setAllowed(true);
		await service.trust("tests", true);
		setSafe(true);
		await service.sync();
		expect(running.size).toBe(0);
		expect(service.views()[0]?.state).toBe("off");
	});

	it("a plugin for a newer plugin API is shown as not able to run, and never starts", async () => {
		const { service, started } = setup({ api: 99 });
		await service.setAllowed(true);
		await service.trust("tests", true);
		expect(started).toEqual([]);
		expect(service.views()[0]).toMatchObject({ state: "failed" });
		expect(service.views()[0]?.message).toMatch(/newer/);
	});

	it("the choices are kept across launches", async () => {
		const first = setup();
		await first.service.setAllowed(true);
		await first.service.trust("tests", true);
		const again = createPluginsService({
			root: path.join(dir, "mods"),
			stateFile: path.join(dir, "plugins-trust.json"),
			host: {
				start: async () => ({ state: "running", handlers: [], tools: [] }),
				stop: () => undefined,
				stopAll: () => undefined,
				state: () => ({ state: "stopped" }),
				tools: () => [],
				call: async () => "",
				hook: () => undefined,
			} as unknown as PluginHost,
			sources: () => [],
			safeMode: () => false,
			off: () => new Set(),
			onTools: () => undefined,
		});
		expect(again.allowed()).toBe(true);
	});
});
