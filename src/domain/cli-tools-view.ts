/**
 * Settings › This computer › Command line tools: one row per tool with one
 * state and at most one button. Pure, so each state is tested without a
 * screen. Short lines on the row, the longer facts in its tooltip.
 */
import {
	CLI_INFO,
	type CliInstallMethod,
	type CliToolState,
} from "./cli-tools";

export type CliRowView = {
	readonly title: string;
	readonly meta: string;
	readonly metaTitle: string;
	readonly badge?: {
		readonly label: "Up to date" | "Update available";
		readonly tone?: "ok";
	};
	readonly action?: {
		readonly label: "Update" | "Updating…";
		readonly disabled: boolean;
	};
};

const METHOD_LINE: Record<CliInstallMethod, string> = {
	native: "Installed with its own installer",
	npm: "Installed with npm",
	homebrew: "Installed with Homebrew",
	bundled: "Part of another app",
	unknown: "",
};

const NOT_INSTALLED_HINT: Record<CliToolState["id"], string> = {
	claude:
		"Install Claude Code from claude.com/claude-code to run chats with it here.",
	codex: "Optional. Chats on your ChatGPT plan only need your ChatGPT sign-in.",
	grok: "Optional. Grok chats only need your Grok sign-in or an xAI key.",
};

const USE_LINE: Record<CliToolState["id"], string> = {
	claude: "Claude Code chats here run this program.",
	codex: "ytimesy only reads its sign-in. Chats here do not run it.",
	grok: "ytimesy only reads its sign-in. Chats here do not run it.",
};

export function cliRowView(
	tool: CliToolState,
	progress: { readonly busy: boolean; readonly line: string | null } = {
		busy: false,
		line: null,
	},
): CliRowView {
	const info = CLI_INFO[tool.id];
	if (!tool.installed)
		return {
			title: info.name,
			meta: "Not installed",
			metaTitle: NOT_INSTALLED_HINT[tool.id],
		};
	const facts = [
		USE_LINE[tool.id],
		tool.method ? METHOD_LINE[tool.method] : "",
		tool.latest ? `Newest: ${tool.latest}.` : "Newest version unknown.",
		tool.command ? `Update runs: ${tool.command}` : "",
		tool.manualCommand ? `In a terminal: ${tool.manualCommand}` : "",
	]
		.filter(Boolean)
		.join(" ");
	const version = tool.version ?? "Installed";
	if (progress.busy)
		return {
			title: info.name,
			meta: progress.line ?? "Updating…",
			metaTitle: facts,
			badge: { label: "Update available" },
			action: { label: "Updating…", disabled: true },
		};
	if (tool.status === "update-available")
		return {
			title: info.name,
			meta: tool.canUpdate
				? `${version} → ${tool.latest}`
				: (tool.manual ?? `${version} → ${tool.latest}`),
			metaTitle: facts,
			badge: { label: "Update available" },
			...(tool.canUpdate
				? { action: { label: "Update", disabled: false } }
				: {}),
		};
	if (tool.status === "up-to-date")
		return {
			title: info.name,
			meta: version,
			metaTitle: facts,
			badge: { label: "Up to date", tone: "ok" },
		};
	return { title: info.name, meta: version, metaTitle: facts };
}
