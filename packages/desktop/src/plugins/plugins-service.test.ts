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
