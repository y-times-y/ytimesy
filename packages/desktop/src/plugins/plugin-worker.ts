/**
 * One full-access plugin's own process (an Electron utility process; plain
 * Node in tests). It loads the plugin's Node file and gives it `ytimesy`:
 *
 *   module.exports.activate = (ytimesy) => {
 *     ytimesy.tools.register({ name, description, inputSchema, run: async (input) => "text" });
 *     ytimesy.hooks.on("turn.finished", (data) => { ... });
 *   };
 *
 * Everything else is plain Node: the plugin has full access to this
 * computer, which is why it runs only after the person allowed it, and here,
 * away from the app's page and main process.
 */
import { createRequire } from "node:module";
import {
	checkedTool,
	type FromPlugin,
	PLUGIN_API_VERSION,
	PLUGIN_HOOKS,
	type PluginHookName,
	type PluginToolInfo,
	type ToPlugin,
} from "./plugin-protocol.ts";

type Port = {
	on(event: "message", listener: (message: { data: unknown }) => void): void;
	postMessage(message: FromPlugin): void;
};

/** Electron's utility process port, or Node's child IPC in tests. */
function parentPort(): Port {
	const electron = (process as unknown as { parentPort?: Port }).parentPort;
	if (electron) return electron;
	return {
		on: (_event, listener) =>
			process.on("message", (data) => listener({ data })),
		postMessage: (message) => process.send?.(message),
	};
}

const port = parentPort();
const tools = new Map<
	string,
	{ info: PluginToolInfo; run: (input: unknown, context: unknown) => unknown }
>();
const hooks = new Map<PluginHookName, ((data: unknown) => unknown)[]>();

const text = (value: unknown) =>
	typeof value === "string" ? value : JSON.stringify(value ?? null, null, 2);
const message = (error: unknown) =>
	error instanceof Error ? error.message : String(error ?? "error");

process.on("uncaughtException", (error) => {
	port.postMessage({ type: "failed", message: message(error).slice(0, 500) });
	process.exit(1);
});
process.on("unhandledRejection", (error) => {
	port.postMessage({ type: "failed", message: message(error).slice(0, 500) });
	process.exit(1);
});

async function activate(file: string) {
	const plugin = createRequire(file)(file) as {
		activate?: (api: unknown) => unknown;
		default?: { activate?: (api: unknown) => unknown };
	};
	const start = plugin.activate ?? plugin.default?.activate;
	if (typeof start !== "function")
		throw new Error("The plugin has no activate(ytimesy) function.");
	await start(
		Object.freeze({
			api: PLUGIN_API_VERSION,
			tools: Object.freeze({
				register(raw: { run?: unknown }) {
					const info = checkedTool(raw);
					if (!info || typeof raw.run !== "function")
						throw new Error(
							"A tool needs a lower-case name and a run function.",
						);
					tools.set(info.name, {
						info,
						run: raw.run as (input: unknown, context: unknown) => unknown,
					});
				},
			}),
			hooks: Object.freeze({
				on(event: PluginHookName, handler: (data: unknown) => unknown) {
					if (!PLUGIN_HOOKS.includes(event))
						throw new Error(`No hook "${event}".`);
					hooks.set(event, [...(hooks.get(event) ?? []), handler]);
				},
			}),
		}),
	);
	port.postMessage({
		type: "ready",
		tools: [...tools.values()].map((tool) => tool.info),
		hooks: [...hooks.keys()],
	});
}

port.on("message", ({ data }) => {
	const request = data as ToPlugin;
	if (request.type === "activate") {
		if (request.api !== PLUGIN_API_VERSION) {
			port.postMessage({
				type: "failed",
				message: `This app speaks plugin API ${request.api}.`,
			});
			return;
		}
		activate(request.file).catch((error) =>
			port.postMessage({
				type: "failed",
				message: message(error).slice(0, 500),
			}),
		);
		return;
	}
	if (request.type === "call") {
		const tool = tools.get(request.tool);
		Promise.resolve()
			.then(() => {
				if (!tool) throw new Error(`No tool "${request.tool}".`);
				return tool.run(request.input, request.context);
			})
			.then(
				(value) =>
					port.postMessage({
						type: "result",
						id: request.id,
						ok: true,
						value: text(value).slice(0, 200_000),
					}),
				(error) =>
					port.postMessage({
						type: "result",
						id: request.id,
						ok: false,
						error: message(error).slice(0, 2000),
					}),
			);
		return;
	}
	if (request.type === "hook") {
		Promise.all(
			(hooks.get(request.event) ?? []).map((handler) =>
				Promise.resolve().then(() => handler(request.data)),
			),
		).then(
			() =>
				port.postMessage({
					type: "result",
					id: request.id,
					ok: true,
					value: "",
				}),
			(error) =>
				port.postMessage({
					type: "result",
					id: request.id,
					ok: false,
					error: message(error).slice(0, 2000),
				}),
		);
	}
});
