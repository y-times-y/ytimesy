import type { DataHub } from "./data-hub.ts";
import {
	agentToolName,
	type FromPlugin,
	PLUGIN_API_VERSION,
	type PluginHookName,
	type PluginToolInfo,
	type ToPlugin,
} from "./plugin-protocol.ts";

/**
 * Runs each allowed full-access plugin in a process of its own and talks to
 * it with typed messages (plugin-protocol.ts). Every call has a time limit; a
 * plugin that crashes, hangs or times out is stopped and marked, its calls
 * fail with a short reason, and nothing else is affected: not the app, not
 * the page, not the other plugins.
 */

/** A plugin's process as the host sees it (an Electron utility process, or a Node child in tests). */
export type PluginProcess = {
	postMessage(message: ToPlugin): void;
	onMessage(listener: (message: FromPlugin) => void): void;
	onExit(listener: (code: number | null) => void): void;
	kill(): void;
};

export type PluginState =
	| { readonly state: "starting" }
	| {
			readonly state: "running";
			readonly tools: readonly PluginToolInfo[];
			readonly handlers: readonly string[];
	  }
	| { readonly state: "stopped" }
	| { readonly state: "failed"; readonly message: string };

export const PLUGIN_TIMEOUTS = { activate: 10_000, call: 120_000, hook: 5_000 };

type Running = {
	readonly folder: string;
	readonly process: PluginProcess;
	state: PluginState;
	hooks: readonly PluginHookName[];
	readonly pending: Map<
		number,
		{ resolve: (value: string) => void; reject: (error: Error) => void }
	>;
};

export function createPluginHost(input: {
	readonly spawn: (folder: string) => PluginProcess;
	readonly timeouts?: Partial<typeof PLUGIN_TIMEOUTS>;
	readonly onChange?: () => void;
	/** Where a plugin's published data goes; a stopped plugin's data is cleared. */
	readonly data?: DataHub;
}) {
	const timeouts = { ...PLUGIN_TIMEOUTS, ...input.timeouts };
	const plugins = new Map<string, Running>();
	let nextId = 1;

	const settle = (plugin: Running, state: PluginState) => {
		plugin.state = state;
		if (state.state === "failed" || state.state === "stopped") {
			input.data?.clear(plugin.folder);
			const reason =
				state.state === "failed"
					? `The plugin stopped: ${state.message}`
					: "The plugin was turned off.";
			for (const waiting of plugin.pending.values())
				waiting.reject(new Error(reason));
			plugin.pending.clear();
		}
		input.onChange?.();
	};
	const fail = (plugin: Running, message: string) => {
		if (plugin.state.state === "failed" || plugin.state.state === "stopped")
			return;
		settle(plugin, { state: "failed", message });
		try {
			plugin.process.kill();
		} catch {
			// already gone
		}
	};

	function request(
		plugin: Running,
		message: ToPlugin & { id: number },
		limitMs: number,
	) {
		return new Promise<string>((resolve, reject) => {
			if (plugin.state.state !== "running") {
				reject(new Error("The plugin is not running."));
				return;
			}
			const timer = setTimeout(() => {
				plugin.pending.delete(message.id);
				reject(
					new Error(
						`The plugin did not answer in ${Math.round(limitMs / 1000)} s.`,
					),
				);
				// A plugin that hangs is stopped, so it cannot hold the turn or the computer.
				fail(plugin, "it did not answer in time");
			}, limitMs);
			plugin.pending.set(message.id, {
				resolve: (value) => {
					clearTimeout(timer);
					resolve(value);
				},
				reject: (error) => {
					clearTimeout(timer);
					reject(error);
				},
			});
			plugin.process.postMessage(message);
		});
	}

	return {
		/** Starts the plugin's process and activates it; resolves with its tools, or its failure. */
		start(folder: string, file: string): Promise<PluginState> {
			plugins.get(folder)?.process.kill();
			const process = input.spawn(folder);
			const plugin: Running = {
				folder,
				process,
				state: { state: "starting" },
				hooks: [],
				pending: new Map(),
			};
			plugins.set(folder, plugin);
			input.onChange?.();
			return new Promise((resolve) => {
				const timer = setTimeout(() => {
					fail(plugin, "it did not start in time");
					resolve(plugin.state);
				}, timeouts.activate);
				process.onMessage((message) => {
					if (message.type === "ready") {
						clearTimeout(timer);
						plugin.hooks = message.hooks;
						settle(plugin, {
							state: "running",
							tools: message.tools,
							handlers: message.handlers ?? [],
						});
						resolve(plugin.state);
						return;
					}
					if (message.type === "failed") {
						clearTimeout(timer);
						fail(plugin, message.message);
						resolve(plugin.state);
						return;
					}
					if (message.type === "publish") {
						if (
							plugin.state.state === "running" ||
							plugin.state.state === "starting"
						)
							input.data?.publish(plugin.folder, message.key, message.json);
						return;
					}
					const waiting = plugin.pending.get(message.id);
					if (!waiting) return;
					plugin.pending.delete(message.id);
					if (message.ok) waiting.resolve(message.value);
					else waiting.reject(new Error(message.error));
				});
				process.onExit((code) => {
					clearTimeout(timer);
					fail(plugin, `its process ended (code ${code ?? "none"})`);
					resolve(plugin.state);
				});
				process.postMessage({
					type: "activate",
					file,
					folder,
					api: PLUGIN_API_VERSION,
				});
			});
		},
		stop(folder: string) {
			const plugin = plugins.get(folder);
			if (!plugin) return;
			plugins.delete(folder);
			settle(plugin, { state: "stopped" });
			plugin.process.kill();
		},
		stopAll() {
			for (const folder of [...plugins.keys()]) this.stop(folder);
		},
		state: (folder: string): PluginState =>
			plugins.get(folder)?.state ?? { state: "stopped" },
		/** The tools of the running plugins, named for the agent. */
		tools() {
			return [...plugins.values()].flatMap((plugin) =>
				plugin.state.state === "running"
					? plugin.state.tools.map((tool) => ({
							...tool,
							folder: plugin.folder,
							tool: tool.name,
							name: agentToolName(plugin.folder, tool.name),
						}))
					: [],
			);
		},
		/** Runs a plugin tool for the agent; rejects with a short reason (time limit, crash, refusal). */
		call(agentName: string, toolInput: unknown, cwd: string | null = null) {
			const found = this.tools().find((tool) => tool.name === agentName);
			const plugin = found ? plugins.get(found.folder) : undefined;
			if (!found || !plugin)
				return Promise.reject(new Error("No such plugin tool is running."));
			return request(
				plugin,
				{
					type: "call",
					id: nextId++,
					tool: found.tool,
					input: toolInput,
					context: { cwd },
				},
				timeouts.call,
			);
		},
		/** A panel's call of a plugin's data handler: JSON in, JSON out; rejects with a short reason. */
		async dataCall(folder: string, name: string, args: unknown) {
			const plugin = plugins.get(folder);
			if (!plugin || plugin.state.state !== "running")
				throw new Error("The plugin is not running.");
			if (!plugin.state.handlers.includes(name))
				throw new Error(`The plugin has no handler "${name}".`);
			const json = await request(
				plugin,
				{ type: "data-call", id: nextId++, name, args },
				timeouts.call,
			);
			return JSON.parse(json) as unknown;
		},
		/** A turn event to every running plugin that listens; a slow or failing hook never holds anything up. */
		hook(event: PluginHookName, data: unknown) {
			for (const plugin of plugins.values())
				if (plugin.state.state === "running" && plugin.hooks.includes(event))
					void request(
						plugin,
						{ type: "hook", id: nextId++, event, data },
						timeouts.hook,
					).catch(() => undefined);
		},
	};
}

export type PluginHost = ReturnType<typeof createPluginHost>;
