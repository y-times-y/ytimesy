/**
 * Models that run on the person's own computer or network: Ollama and LM
 * Studio, found by the app, or any OpenAI-compatible server they name. Only
 * model names leave the computer; the address and key stay in the app.
 */
import { type LocalProvider, parseLocalRouteId } from "./local-route";

export const LOCAL_SERVERS = ["ollama", "lm-studio", "local-server"] as const;
export type LocalServer = (typeof LOCAL_SERVERS)[number];

/** Where the two apps listen unless told otherwise. */
export const LOCAL_SERVER_URLS: Record<
	Exclude<LocalServer, "local-server">,
	string
> = {
	ollama: "http://127.0.0.1:11434/v1",
	"lm-studio": "http://127.0.0.1:1234/v1",
};

/** The context an agent is given when the model allows it. */
export const LOCAL_CONTEXT_TARGET = 32_768;
/** The same on a computer with memory to spare (48 GB or more). */
export const LOCAL_CONTEXT_LARGE = 65_536;
/** Below this the agent's own instructions leave too little room to work. */
export const LOCAL_CONTEXT_MINIMUM = 32_000;

/**
 * Left out of a turn with less than LOCAL_CONTEXT_LARGE: with every tool the
 * instructions alone took 77,000 characters (2026-12-29), most of a 32K
 * context, and a chat could not start.
 */
export const SMALL_CONTEXT_HIDDEN_TOOLS: readonly string[] = [
	"app_customize",
	"browser_click",
	"browser_dispatch_key",
	"browser_fill",
	"browser_inspect",
	"browser_js",
	"browser_open",
	"browser_page_info",
	"browser_press",
	"browser_screenshot",
	"browser_scroll",
	"browser_type",
	"browser_wait",
	"browser_wait_for_element",
	"browser_wait_for_load",
	"browser_wait_for_network_idle",
	"canvas",
	"read_canvas",
	"goal",
	"html_preview",
	"html_render",
	"inspect",
	"look",
	"message_thread",
	"read_thread",
	"move_to_cloud",
	"describe_secret",
	"save_project_secret",
	"update_memory",
	"forget_memory",
];

export function isLocalServer(provider: unknown): provider is LocalServer {
	return (LOCAL_SERVERS as readonly unknown[]).includes(provider);
}

/** The model of a route runs on the person's own computer or network. */
export function isLocalServerRoute(modelId: string | null | undefined) {
	return Boolean(
		modelId && isLocalServer(parseLocalRouteId(modelId)?.provider),
	);
}

/**
 * What an agent on a local model may switch to or give its subagents: other
 * local models only. The person may have chosen one so that nothing is sent
 * to a provider, so leaving it is theirs to decide.
 */
export function modelsWithinReach<T extends { readonly id: string }>(
	models: readonly T[],
	current: string | null | undefined,
): readonly T[] {
	return isLocalServerRoute(current)
		? models.filter((model) => isLocalServerRoute(model.id))
		: models;
}

const PRIVATE_NAME =
	/(^|\.)(localhost|local|lan|internal|home|home\.arpa|ts\.net)$/;

function privateHost(host: string) {
	const name = host.replace(/^\[|\]$/g, "").toLowerCase();
	if (name === "::1" || /^f[cd][0-9a-f]{2}:/.test(name)) return true;
	const ip = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(name);
	if (ip) {
		const [a, b] = [Number(ip[1]), Number(ip[2])];
		return (
			a === 127 ||
			a === 10 ||
			(a === 192 && b === 168) ||
			(a === 172 && b >= 16 && b <= 31) ||
			(a === 100 && b >= 64 && b <= 127)
		);
	}
	if (name.includes(":")) return false;
	return !name.includes(".") || PRIVATE_NAME.test(name);
}

/** A typed address as it is kept, or why it cannot be a local server's. */
export function localServerAddress(
	value: string,
): { readonly url: string } | { readonly problem: string } {
	const typed = value.trim();
	let url: URL;
	try {
		url = new URL(/^[a-z]+:\/\//i.test(typed) ? typed : `http://${typed}`);
	} catch {
		return { problem: "Use an address like http://localhost:8080/v1." };
	}
	if (!/^https?:$/.test(url.protocol) || url.username || url.password)
		return { problem: "Use an address like http://localhost:8080/v1." };
	if (!privateHost(url.hostname))
		return {
			problem: "Use an address on this computer or your own network.",
		};
	const path = url.pathname.replace(/\/+$/, "");
	return { url: `${url.origin}${path || "/v1"}` };
}

/** The login slot of a local server: its address, and a key when it asks for one. */
export type LocalServerLogin = { readonly url: string; readonly key?: string };

export function parseLocalServerLogin(value: string): LocalServerLogin | null {
	try {
		const saved = JSON.parse(value) as { url?: unknown; key?: unknown };
		if (typeof saved?.url !== "string") return null;
		const address = localServerAddress(saved.url);
		if ("problem" in address) return null;
		return {
			url: address.url,
			...(typeof saved.key === "string" && saved.key ? { key: saved.key } : {}),
		};
	} catch {
		return null;
	}
}

export function localServerLogin(login: LocalServerLogin) {
	return JSON.stringify(login);
}

export type LocalServerProvider = Extract<LocalProvider, LocalServer>;
