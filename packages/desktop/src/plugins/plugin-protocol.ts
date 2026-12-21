/**
 * The typed messages between the app and one full-access plugin's own
 * process (plugin-host.ts on the app's side, plugin-worker.ts in the plugin's
 * process). A plugin never runs in the page or in the app's main process.
 */
export const PLUGIN_API_VERSION = 1;

export type PluginToolInfo = {
	readonly name: string;
	readonly description: string;
	/** A JSON Schema object for the tool's input. */
	readonly inputSchema: Record<string, unknown>;
};

export type PluginHookName = "turn.started" | "turn.finished";
export const PLUGIN_HOOKS: readonly PluginHookName[] = [
	"turn.started",
	"turn.finished",
];

/** App to plugin process. */
export type ToPlugin =
	| {
			readonly type: "activate";
			readonly file: string;
			readonly folder: string;
			readonly api: number;
	  }
	| {
			readonly type: "call";
			readonly id: number;
			readonly tool: string;
			readonly input: unknown;
			/** The chat's working folder on this computer, when the turn has one. */
			readonly context: { readonly cwd: string | null };
	  }
	| {
			readonly type: "hook";
			readonly id: number;
			readonly event: PluginHookName;
			readonly data: unknown;
	  }
	| {
			/** A panel's call of a handler the plugin registered with `ytimesy.data.handle`. */
			readonly type: "data-call";
			readonly id: number;
			readonly name: string;
			readonly args: unknown;
	  };

/** Plugin process to app. */
export type FromPlugin =
	| {
			readonly type: "ready";
			readonly tools: readonly PluginToolInfo[];
			readonly hooks: readonly PluginHookName[];
			readonly handlers?: readonly string[];
	  }
	| {
			/** `ytimesy.data.publish(key, json)`: the value as JSON text. */
			readonly type: "publish";
			readonly key: string;
			readonly json: string;
	  }
	| {
			readonly type: "result";
			readonly id: number;
			readonly ok: true;
			readonly value: string;
	  }
	| {
			readonly type: "result";
			readonly id: number;
			readonly ok: false;
			readonly error: string;
	  }
	| { readonly type: "failed"; readonly message: string };

const TOOL_NAME = /^[a-z][a-z0-9_]{0,39}$/;

/** A tool a plugin registered, checked; null when it is not usable. */
export function checkedTool(raw: unknown): PluginToolInfo | null {
	if (!raw || typeof raw !== "object") return null;
	const tool = raw as Record<string, unknown>;
	if (typeof tool.name !== "string" || !TOOL_NAME.test(tool.name)) return null;
	const description =
		typeof tool.description === "string" ? tool.description.slice(0, 1000) : "";
	const schema =
		tool.inputSchema &&
		typeof tool.inputSchema === "object" &&
		!Array.isArray(tool.inputSchema)
			? (tool.inputSchema as Record<string, unknown>)
			: { type: "object", properties: {} };
	return { name: tool.name, description, inputSchema: schema };
}

/** The name the agent sees: the plugin's folder and the tool, so two plugins never collide. */
export function agentToolName(folder: string, tool: string) {
	return `plugin_${folder.replace(/-/g, "_")}_${tool}`.slice(0, 64);
}
