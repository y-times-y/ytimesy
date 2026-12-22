import type { AgentProviderId } from "./agent-provider";
import { agentProviderById } from "./agent-provider";
import type { UserAgentAccount } from "./user-agent-account";

export type SettingsSection =
	| "account"
	| "chat"
	| "privacy"
	| "memory"
	| "github"
	| "import"
	| "computer"
	| "project"
	| "agents"
	| "plugins"
	| "mods"
	| "mcp"
	| "usage"
	| "referral"
	| "archived"
	| "support";

/**
 * Whether the account uses ytimesy's cloud: referral rewards and the cloud
 * usage windows only mean something there. Outside local-only mode it always
 * does; in local-only mode (chats and projects on the computer, no server
 * record) only once it has a project the server holds.
 */
export function accountUsesCloud(input: {
	readonly localOnly: boolean;
	readonly projects: readonly { readonly id: string }[];
}): boolean {
	return (
		!input.localOnly ||
		input.projects.some((project) => !project.id.startsWith("local-"))
	);
}

export function settingsNavItems(
	options: {
		readonly usesCloud?: boolean;
		readonly desktop?: boolean;
		/** The customization flag (customization-flag.ts): Mods only when on. */
		readonly customization?: boolean;
	} = {},
): readonly {
	readonly id: SettingsSection;
	readonly label: string;
}[] {
	const all = [
		{ id: "account", label: "Account" },
		{ id: "chat", label: "Chat" },
		{ id: "privacy", label: "Privacy" },
		{ id: "memory", label: "Memory" },
		{ id: "github", label: "GitHub" },
		{ id: "import", label: "Import" },
		{ id: "computer", label: "This computer" },
		{ id: "project", label: "Project" },
		{ id: "agents", label: "Agents" },
		{ id: "plugins", label: "Plugins" },
		{ id: "mods", label: "Mods" },
		{ id: "mcp", label: "MCP servers" },
		{ id: "usage", label: "Usage" },
		{ id: "referral", label: "Referral" },
		{ id: "archived", label: "Archived" },
		{ id: "support", label: "Support" },
	] as const;
	// Referral earns a reset of a cloud usage window: nothing to offer without the cloud.
	// In the desktop app, Agents holds the CLOUD sign-ins (ChatGPT, Claude and Grok
	// plans, keys); the computer's own models are under This computer. So there it
	// is called Cloud agents, and an account without the cloud has no use for it.
	return all
		.filter(
			(item) =>
				!(options.usesCloud === false && item.id === "referral") &&
				!(options.customization !== true && item.id === "mods") &&
				!(
					options.desktop &&
					options.usesCloud === false &&
					item.id === "agents"
				),
		)
		.map((item) =>
			options.desktop && item.id === "agents"
				? { ...item, label: "Cloud agents" }
				: item,
		);
}

/** `?settings=import` (the desktop app's menu, shared links): the section to open. */
export function settingsSectionFromSearch(
	search: string,
): SettingsSection | null {
	const value = new URLSearchParams(search).get("settings");
	return settingsNavItems().find((item) => item.id === value)?.id ?? null;
}

export function accountDisplayName(input: {
	readonly name?: string | null;
	readonly email?: string | null;
}): string {
	const name = input.name?.trim();
	if (name) return name;
	const email = input.email?.trim();
	if (email) return email.split("@")[0] || email;
	return "Signed in";
}

export function accountInitials(input: {
	readonly name?: string | null;
	readonly email?: string | null;
}): string {
	const source = accountDisplayName(input);
	const parts = source.split(/[\s._-]+/).filter(Boolean);
	const letters = (parts[0]?.[0] ?? "y") + (parts[1]?.[0] ?? "");
	return letters.slice(0, 2).toUpperCase();
}

export function githubConnectionCopy(connected: boolean): string {
	return connected
		? "GitHub is connected. ytimesy can clone the repositories you granted."
		: "Connect GitHub to add a repository and start a chat.";
}

export function harnessSettingsCopy(input: {
	readonly id: AgentProviderId;
	readonly account: UserAgentAccount | null;
}): string {
	if (input.id === "codex") {
		if (input.account?.status === "connected") {
			const email = input.account.email?.trim();
			return email ? `ChatGPT connected as ${email}.` : "ChatGPT is connected.";
		}
		if (input.account?.status === "expired") {
			return (
				input.account.message ||
				"ChatGPT sign-in expired. Reconnect from the composer."
			);
		}
	}
	return `Connect ${agentProviderById(input.id).name} from the harness picker in the composer.`;
}
