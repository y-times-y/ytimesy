/**
 * Agents that speak the Agent Client Protocol (ACP) over stdio, run on the
 * user's own computer with their own login (docs/research/acp-and-antigravity-2026-12-04.md).
 * One generic route runs them all: `local/acp-<agent>/<model>`. The table
 * below is the only agent-specific part: what to start, how to find it, and
 * what to tell the person when it is not signed in. ytimesy never reads or
 * stores an agent's credentials.
 */
import type { LocalProvider } from "./local-route";

export type AcpProvider = "acp-antigravity" | "acp-grok";

export type AcpAgent = {
	/** The local provider id, also the route's provider part. */
	readonly provider: AcpProvider;
	/** The plain name, as the picker and Settings say it. */
	readonly name: string;
	readonly command: string;
	readonly args: readonly string[];
	/** An environment variable that names another binary (tests, unusual installs). */
	readonly binEnv: string;
	readonly installUrl: string;
	/** The command that signs the agent in, run by the person in a terminal. */
	readonly signInCommand: string;
	/** What to do when the agent says it is not signed in; one short line. */
	readonly signInHint: string;
	/**
	 * Auth methods ytimesy may ask the agent to use by itself: ones that reuse
	 * the agent's own cached login without a browser or a prompt. Anything
	 * else the agent offers needs the person at a terminal.
	 */
	readonly silentAuth: readonly string[];
};

export const ACP_AGENTS: Readonly<Record<AcpProvider, AcpAgent>> = {
	"acp-antigravity": {
		provider: "acp-antigravity",
		name: "Antigravity",
		command: "agy",
		args: ["acp"],
		binEnv: "YTIMESY_ACP_ANTIGRAVITY_BIN",
		installUrl: "https://antigravity.google/docs/install",
		signInCommand: "agy",
		signInHint:
			"Antigravity is not signed in. Run `agy` in a terminal and sign in, then send again.",
		silentAuth: [],
	},
	"acp-grok": {
		provider: "acp-grok",
		name: "Grok Build",
		command: "grok",
		args: ["agent", "stdio"],
		binEnv: "YTIMESY_ACP_GROK_BIN",
		installUrl: "https://docs.x.ai/build/overview",
		signInCommand: "grok login",
		signInHint:
			"Grok Build is not signed in. Run `grok login` in a terminal, then send again.",
		silentAuth: ["cached_token"],
	},
};

export const ACP_PROVIDERS = Object.keys(ACP_AGENTS) as AcpProvider[];

export function isAcpProvider(provider: string): provider is AcpProvider {
	return Object.hasOwn(ACP_AGENTS, provider);
}

export function acpAgent(provider: LocalProvider): AcpAgent | null {
	return isAcpProvider(provider) ? ACP_AGENTS[provider] : null;
}

/** The model a route names when the agent's own default is wanted. */
export const ACP_DEFAULT_MODEL = "default";
