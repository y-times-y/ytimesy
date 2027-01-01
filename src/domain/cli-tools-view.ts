/**
 * Settings › This computer › Command line tools: Claude Code with one state
 * and at most one button, then whether the ChatGPT and Grok plans are signed
 * in. Pure, so each state is tested without a screen. Short lines on the row,
 * the longer facts in its tooltip.
 */
import {
	CLI_INFO,
	type CliAutoUpdateView,
	type CliInstallMethod,
	type CliToolState,
} from "./cli-tools";
import type { LocalChatsState } from "./desktop-bridge";

export type CliRowView = {
	readonly title: string;
	readonly meta: string;
	readonly metaTitle: string;
	readonly badge?: {
		readonly label: "Up to date" | "Update available" | "Needs repair";
		readonly tone?: "ok";
	};
	/** For the person to run, shown beside the line. */
	readonly command?: string;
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
};

const USE_LINE: Record<CliToolState["id"], string> = {
	claude: "Claude Code chats here run this program.",
};

/** Why only one tool is listed with a version. */
export const ONLY_CLAUDE_UPDATES =
	"ChatGPT and Grok threads run in ytimesy itself, so only Claude Code needs updating.";

export type PlanRow = {
	readonly id: "codex" | "grok";
	readonly title: string;
	readonly meta: string;
};

/** The two plans whose chats run no program here: signed in or not, nothing about a version. */
export function planRows(
	state: Pick<LocalChatsState, "providers" | "logins">,
): readonly PlanRow[] {
	const grok = state.providers.includes("xai");
	return [
		{
			id: "codex",
			title: "ChatGPT",
			meta: state.providers.includes("codex") ? "Signed in" : "Not signed in",
		},
		{
			id: "grok",
			title: "Grok",
			// Without a Grok sign-in here, what connects it is an xAI key.
			meta: !grok
				? "Not signed in"
				: state.logins && !state.logins.grokCli.login
					? "Connected with an xAI key"
					: "Signed in",
		},
	];
}

export function cliRowView(
	tool: CliToolState,
	progress: { readonly busy: boolean; readonly line: string | null } = {
		busy: false,
		line: null,
	},
	autoUpdate?: CliAutoUpdateView,
): CliRowView {
	const info = CLI_INFO[tool.id];
	if (!tool.version && autoUpdate?.repair)
		return {
			title: info.name,
			meta: "The update left no working copy. Run this in a terminal:",
			metaTitle: USE_LINE[tool.id],
			command: autoUpdate.repair,
			badge: { label: "Needs repair" },
		};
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
	const itself =
		!autoUpdate?.on || !tool.updatesItself
			? ""
			: autoUpdate.updatedTo && autoUpdate.updatedTo === tool.version
				? " · Updated automatically"
				: " · Updates automatically";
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
			meta: `${version}${itself}`,
			metaTitle: facts,
			badge: { label: "Up to date", tone: "ok" },
		};
	return { title: info.name, meta: `${version}${itself}`, metaTitle: facts };
}
