import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { jsonSchema, type ModelMessage, type ToolSet, tool } from "ai";
import { localVisualQaInstructions } from "#/domain/agent-desktop";
import { exchangeOfTurn } from "#/domain/agent-exchange";
import { applyApiProgress } from "#/domain/api-progress";
import { type ApiTokenUsage, addApiTokenUsage } from "#/domain/api-token-usage";
import { DeviceWorkspaceFailure } from "#/domain/api-turn-failure";
import { apiTurnSettings } from "#/domain/api-turn-settings";
import {
	APP_CUSTOMIZE_TOOL,
	appCustomizeInstructions,
} from "#/domain/app-customize";
import { artifactInstructions } from "#/domain/artifact";
import {
	backgroundCommandLabel,
	formatCommandDuration,
} from "#/domain/background-command";
import { CANVAS_TOOL, canvasInstructions } from "#/domain/canvas";
import {
	CLAUDE_EDIT_NATIVE_TOOLS,
	CLAUDE_FILE_NATIVE_TOOLS,
	READ_ONLY_HELPER_LINE,
} from "#/domain/claude-code-parity";
import {
	CLAUDE_CODE_MCP_SERVER,
	CLAUDE_CODE_SIGNED_OUT_MESSAGE,
	type ClaudeContext,
	COMPACTED_LINE,
	claudeAuthFromStatus,
	claudeCodeEffects,
	claudeCodeFailure,
	claudeCodePrompt,
	claudeContextRequest,
	isClaudeCodeSessionId,
	isClaudeCodeSignedOut,
	PICK_UP_NOTE,
	UNFINISHED_REQUEST_NOTE,
	withoutUnfinishedRequests,
	withReportedWindow,
} from "#/domain/claude-code-stream";
import { createClaudeLiveStep } from "#/domain/claude-live-step";
import { createClaudeLiveWords } from "#/domain/claude-live-words";
import { connectingServers, mcpServerStates } from "#/domain/claude-mcp-status";
import { helperMayWake } from "#/domain/helper-wait";
import {
	HTML_PREVIEW_TOOL,
	HTML_RENDER_TOOL,
	type HtmlPreviewPort,
	htmlRenderInstructions,
} from "#/domain/html-render";
import { SessionItemId } from "#/domain/ids";
import type { LocalBrowserLink } from "#/domain/local-browser";
import type { LocalComputerLink, TurnOrigin } from "#/domain/local-computer";
import { isSafeLocalModelId, localRouteId } from "#/domain/local-route";
import {
	localMemoryInstructions,
	localMemoryPart,
} from "#/domain/memory-core/prompt";
import { latestUserText } from "#/domain/memory-core/request";
import { INSPECT_TOOL, LOOK_TOOL } from "#/domain/mods-self-check";
import { MOVE_TO_CLOUD_TOOL } from "#/domain/move-to-cloud";
import {
	cleanNextSuggestion,
	nextSuggestionAllowed,
} from "#/domain/next-suggestion";
import {
	customizeInstructions,
	OPEN_CUSTOMIZE_TOOL,
} from "#/domain/open-customize";
import { CHANGE_MODEL_TOOL } from "#/domain/own-model";
import { committedChangesItem, type SessionItem } from "#/domain/session-item";
import {
	isSideChat,
	sideChatInstructions,
	sideChatReadOnly,
} from "#/domain/side-chat";
import {
	COMPACT_COMMAND_TEXT,
	isCompactCommandText,
} from "#/domain/slash-command";
import { isReaderRole } from "#/domain/subagent";
import type { AgentSessionRecord } from "../adapters/agent-sessions";
import { apiAgentCommandTools } from "../services/api-agent-command-tools";
import { askUserTools } from "../services/ask-user-tool";
import { canvasTools } from "../services/canvas-tool";
import { chatWakeTools } from "../services/chat-wake-tool";
import { htmlRenderTools } from "../services/html-render-tool";
import { memoryCoreTools } from "../services/memory-core-tools";
import { chatMoveTools } from "../services/move-to-cloud-tool";
import { openCustomizeTools } from "../services/open-customize-tool";
import { pushApprovalTools } from "../services/push-approval-tool";
import {
	STOP_COMMAND_TOOL,
	stopCommandTools,
} from "../services/stop-command-tool";
import type { PeerSendAnswer } from "../services/thread-peer-paid";
import { threadPeerTools } from "../services/thread-peer-tools";
import { NEXT_SUGGESTION_BOUND_MS } from "../services/turn-next-suggestion";
import { turnProgressWriter } from "../services/turn-progress-writer";
import { claudeStartsHeld, untilClaudeMayStart } from "./claude-cli-hold";
import { claudeFileToolRules } from "./claude-file-tool-rules";
import { claudeReachProbe, type ReachProbe, watchReach } from "./claude-reach";
import { debugStep } from "./debug-trace";
import {
	type ClaudeYSquared,
	ClaudeYSquaredRefused,
	startClaudeYSquared,
} from "./device-claude-y-squared";
import {
	localChatMemoryCore,
	localChatProject,
	localMemoryEnabled,
} from "./device-memory";
import {
	type DeviceMoveOptions,
	deviceMoveForTurn,
} from "./device-move-to-cloud";
import {
	appCustomizeWrites,
	type DeviceCustomize,
	type DeviceExtraTool,
	inspectTool,
	lookTool,
} from "./device-turn-ports";
import {
	assertFolderAccess,
	type ChatBranchRecord,
	chatWorktreePlace,
	dropPreparedWorktree,
	ensureChatWorktree,
	helperCheckout,
	isFirstUserTurn,
	LocalFolderRefused,
	lastMessageConfirmsGitSetup,
	localTurnCommit,
	portCommitAuthor,
	prepareChatWorktree,
	git as runGit,
} from "./device-workspace";
import {
	browserToolsForClaude,
	type LocalBrowserMcp,
	type LoopbackTurn,
	startLoopbackMcp,
	toolList,
} from "./local-browser-mcp";
import {
	type ClaudeTask,
	type LocalClaudeBackground,
	newClaudeCommandId,
} from "./local-claude-background";
import {
	claudeUserSettingsOn,
	claudeVersionNoteOnce,
	installedClaudeVersion,
	LOCAL_YTIMESY_TOOLS,
	localClaudeConfig,
	localClaudeConfigArgs,
	localClaudeEffortArgs,
	takeClaudeUpdatedLine,
} from "./local-claude-config";
import {
	claudeKey,
	claudeProcess,
	type KeptClaudes,
	lastClaudeRecipe,
	readClaudeRecipe,
	saveClaudeRecipe,
} from "./local-claude-kept";
import { startComputerTurnForClaude } from "./local-computer-use";
import {
	canWakeHelper,
	fileHelperReport,
	localDelegationTools,
	localOwnModelTools,
	parkWaitingHelper,
} from "./local-delegation";
import { localGitGuard } from "./local-git-guard";
import { devicePushRequests, takeRefusedPush } from "./local-push-requests";
import type { SteeredMessage } from "./local-queue";
import { localViewImageTools } from "./local-view-image";
import {
	localWorkspaceId,
	localWorkspaceMachines,
} from "./local-workspace-machines";
import { TurnBoxLeaseLost, type TurnBoxTurnSession } from "./turn-box-client";

/**
 * Claude Code on the user's own computer (docs/local-execution.md,
 * "Logins"): a local chat on Claude Code runs the user's installed `claude`
 * CLI in the chat's worktree, signed in as they are (their Claude plan or
 * their key; ytimesy never sees it). Its stream-json lines become the chat's
 * items with the same mapping the cloud's Claude Code turns use
 * (claude-code-stream.ts); its session id is kept on this computer, so the
 * chat's next turn resumes the same Claude Code session. Pushes to the
 * default branch still wait for the user's approval (the git guard).
 */

export type ClaudeCodeOnComputer = {
	readonly allowed: (folder: string) => boolean;
	/** Folders where the user turned the default-branch push guard off (the app's own choice). */
	readonly allowDefaultPush?: (folder: string) => boolean;
	/** Where this computer remembers each chat's branch (the local store). */
	readonly chatBranch?: ChatBranchRecord;
	readonly env?: NodeJS.ProcessEnv;
	/** The CLI (default: `claude` on PATH, or YTIMESY_CLAUDE_BIN). */
	readonly bin?: string;
	/** How the installed CLI's version is read (default: `claude --version`); a test's own. */
	readonly detectVersion?: () => Promise<string | null>;
	/** How often a Stop is looked for (ms). */
	readonly pollMs?: number;
	/** How long the CLI may run without printing anything before the turn ends with an error (ms). */
	readonly startBoundMs?: number;
	/** Whether this computer reaches Claude (default: a connection to it, claude-reach.ts), asked after `quietMs` of silence; a test's own. */
	readonly reach?: { readonly probe: ReachProbe; readonly quietMs?: number };
	/** The desktop app's built-in browser: offered to the CLI as MCP tools for this turn. */
	readonly browser?: LocalBrowserLink;
	/** The desktop app's opt-in computer use: offered to the CLI as MCP tools for this turn. */
	readonly computer?: LocalComputerLink;
	/** Where the turn was started (computer use asks again in a turn started elsewhere). */
	readonly origin?: TurnOrigin;
	/** The app's memory folder: the chat's memory tools and notes come from there (device-memory.ts). */
	readonly memoryDir?: string;
	/** The app's own tools for its chats: app_customize (changing the app itself) is offered to the CLI too. */
	readonly extraTools?: () => Promise<readonly DeviceExtraTool[]>;
	/** The desktop app's offscreen window: draws an inline page for html_preview. */
	readonly htmlPreview?: HtmlPreviewPort;
	/** Seeing and checking a change to ytimesy itself: look, inspect, and the self-check after a write. */
	readonly customize?: DeviceCustomize;
	/** Folders the app owns and edits live (the mods folder): the CLI works there, not in a worktree. */
	readonly worksInPlace?: (folder: string) => boolean;
	/**
	 * Where a CLI whose commands still run is kept once its turn is over
	 * (local-claude-background.ts). Absent (a helper, whose report is its
	 * turn's end): the turn waits for them, up to `taskWaitMs`.
	 */
	readonly background?: LocalClaudeBackground;
	readonly taskWaitMs?: number;
	/** Where the CLI waits for the chat's next message once it answered (local-claude-kept.ts); absent: it ends with its turn. */
	readonly kept?: KeptClaudes;
	/** How long a kept CLI may stay silent about a message before the turn starts its own (ms). */
	readonly keptUnreadMs?: number;
	/** The local store's history, for move_to_cloud. */
	readonly history?: DeviceMoveOptions["history"];
	/** The native "move this chat?" question; absent: no move. */
	readonly confirmMove?: DeviceMoveOptions["confirmMove"];
};

/** The longest a turn that cannot leave its commands running waits for them after its answer. */
export const CLAUDE_TASK_WAIT_MS = 10 * 60_000;
/** A task started or ended as the answer was written is told right after it. */
const PARK_GRACE_MS = 300;
/** Claude Code counts its context at most this often while it works, and once at the end. */
const CONTEXT_ASK_MS = 5_000;
/** No count by then (an older Claude Code): our own reading is shown. */
const CONTEXT_ANSWER_MS = 1_500;
/** A message written to the CLI is read at once when it is idle; not read by then, it is not going to be. */
const UNREAD_MESSAGE_MS = 30_000;
/** A kept CLI repeats a message within milliseconds: silent this long, it does not work. */
const KEPT_UNREAD_MS = 5_000;
/** A start shorter than this is not explained. */
const CONNECTING_AFTER_MS = 600;
/**
 * How long Claude Code waits for a tool server of the person's that does not
 * answer (its own default: 30 s, on every message). `env` in their Claude
 * settings wins over it, as does the variable itself.
 */
export const LOCAL_MCP_TIMEOUT_MS = 10_000;

/** The memory notes as a CLI that started with an older list of them is told. */
const memoryNote = (index: string) =>
	`Runtime note, not a user request: your memory notes changed. This list replaces the one in your instructions.\n${index || "(no notes)"}`;

/**
 * One message as the CLI reads it from an open input (`--input-format
 * stream-json`). Written while it works it is read after the next tool result;
 * an answer without tools has none, so there `cut` ends the model call that
 * writes it and the next call has the message (measured on 2.1.296 and
 * 2.1.357: 0.02 s, where it otherwise waited for the whole answer).
 */
const inputLine = (uuid: string, text: string, cut = false) =>
	`${JSON.stringify({ type: "user", uuid, ...(cut ? { priority: "now" } : {}), message: { role: "user", content: [{ type: "text", text }] } })}\n`;

/** What a model that starts beside its own running commands is told (the CLI says they did not finish). */
const stillRunningNote = (tasks: readonly ClaudeTask[]) =>
	`Runtime note, not a user request: background commands you started earlier in this chat are still running, whatever another notice says: ${tasks.map((task) => `\`${task.label}\` (${formatCommandDuration(Date.now() - task.startedAt)}, id ${task.commandId})`).join(", ")}. Do not start them again; end one you no longer need, or are about to replace, with ${STOP_COMMAND_TOOL}.`;

type OpenTask = {
	readonly toolUseId: string | null;
	readonly label: string;
	readonly startedAt: number;
};

/** The timeline with a running record on the card of each command left running (a card of its own when none shows it). */
export function withClaudeBackground(
	items: readonly SessionItem[],
	turnId: string,
	tasks: readonly (ClaudeTask & { readonly toolUseId: string | null })[],
): SessionItem[] {
	const next = [...items];
	for (const task of tasks) {
		const background = {
			id: task.commandId,
			label: task.label,
			startedAt: task.startedAt,
		};
		const at = next.findIndex(
			(item) =>
				item.kind === "dynamicToolCall" &&
				task.toolUseId !== null &&
				item.id === `${turnId}:${task.toolUseId}`,
		);
		const card = next[at];
		if (card?.kind === "dynamicToolCall") next[at] = { ...card, background };
		else
			next.push({
				kind: "dynamicToolCall",
				id: SessionItemId(`${turnId}:${task.commandId}`),
				tool: "Bash",
				input: JSON.stringify({ command: task.label }),
				status: "completed",
				background,
			});
	}
	return next;
}

/** How long the CLI waits for a tool: a helper's report, or the person's answer to the Mac's move question. */
const HELPER_CALL_MS = 11 * 60_000;
const PERSON_CALL_MS = 60 * 60_000;

/**
 * The chat's own record: whether it is a helper, and whose. Null when it
 * cannot be read, which callers take as "not known to be a person's root chat".
 */
async function ownChat(
	session: TurnBoxTurnSession,
): Promise<AgentSessionRecord | null> {
	try {
		return (await session.port("sessionMetadata", {
			sessionId: session.turn.session_id,
		})) as AgentSessionRecord | null;
	} catch {
		return null;
	}
}

/** app_customize from the app's own tools as an MCP tool for the CLI; open_customize without it. */
export async function appCustomizeForClaude(
	extraTools: ClaudeCodeOnComputer["extraTools"],
	/** The turn's checks: a write starts them and its result carries what the self-check found. */
	checks?: {
		readonly customize: DeviceCustomize;
		readonly turnId: string;
		/** Called when a write or delete goes through: the turn now changes the app. */
		readonly changed: () => void;
	},
): Promise<ToolSet> {
	const offered = (await extraTools?.().catch(() => []))?.find(
		(entry) => entry.builtIn && entry.name === APP_CUSTOMIZE_TOOL,
	);
	if (!offered) return openCustomizeTools();
	return {
		[APP_CUSTOMIZE_TOOL]: tool({
			description: offered.description,
			inputSchema: jsonSchema(
				offered.inputSchema as Parameters<typeof jsonSchema>[0],
			),
			execute: async (input: unknown) => {
				const writes = Boolean(checks) && appCustomizeWrites(input);
				if (checks && writes) {
					checks.changed();
					// The picture of the window before this write lands.
					await checks.customize.start(checks.turnId).catch(() => undefined);
				}
				const result = await offered.call(input, { cwd: null });
				if (!checks || !writes) return result;
				// As the builder loop's afterTool: what the change broke comes back with the write.
				const note = await checks.customize
					.afterTool(checks.turnId, APP_CUSTOMIZE_TOOL)
					.catch(() => null);
				return note ? `${result}\n\n${note}` : result;
			},
		}),
	};
}

/**
 * The CLI to run: YTIMESY_CLAUDE_BIN, else `claude` from the usual install
 * places (the app also takes the login shell's PATH, shell-path.ts), else
 * `claude` on PATH.
 */
export function claudeCodeBinary(env: NodeJS.ProcessEnv = process.env) {
	if (env.YTIMESY_CLAUDE_BIN) return env.YTIMESY_CLAUDE_BIN;
	const home = env.HOME ?? env.USERPROFILE ?? os.homedir();
	const candidates =
		process.platform === "win32"
			? [
					path.join(env.APPDATA ?? "", "npm", "claude.cmd"),
					path.join(home, ".local", "bin", "claude.exe"),
				]
			: [
					path.join(home, ".claude", "local", "claude"),
					path.join(home, ".local", "bin", "claude"),
					"/opt/homebrew/bin/claude",
					"/usr/local/bin/claude",
				];
	return candidates.find((file) => fs.existsSync(file)) ?? "claude";
}

export type ClaudeLaunch =
	| { readonly command: string; readonly args: string[] }
	| { readonly error: string };

/**
 * What to start for the Claude Code CLI, never through a shell. On Windows an
 * .exe starts as it is; an npm .cmd shim is read for the node script it runs
 * (a .cmd cannot be started without cmd.exe, which would parse the
 * arguments), and started with its own node.exe or the user's node.
 */
export function claudeLaunch(
	bin: string,
	args: string[],
	options: {
		readonly platform?: NodeJS.Platform;
		readonly readFile?: (file: string) => string;
		readonly exists?: (file: string) => boolean;
	} = {},
): ClaudeLaunch {
	if ((options.platform ?? process.platform) !== "win32")
		return { command: bin, args };
	if (!/\.(cmd|bat)$/i.test(bin)) return { command: bin, args };
	const unresolved: ClaudeLaunch = {
		error: `Claude Code is installed as ${bin}, which ytimesy cannot start safely. Reinstall it with the native installer (claude.com/claude-code), then send again.`,
	};
	let shim: string;
	try {
		shim = (options.readFile ?? ((file) => fs.readFileSync(file, "utf8")))(bin);
	} catch {
		return unresolved;
	}
	// The last quoted %dp0% path to a script or program is what the shim runs.
	const targets = [
		...shim.matchAll(/"%dp0%\\([^"%]+\.(?:js|mjs|cjs|exe))"/gi),
	].map((match) => match[1] as string);
	const target = targets.at(-1);
	if (!target || /(^|\\)node\.exe$/i.test(target)) return unresolved;
	const folder = bin.slice(
		0,
		Math.max(bin.lastIndexOf("\\"), bin.lastIndexOf("/")),
	);
	const full = `${folder}\\${target}`;
	if (/\.exe$/i.test(target)) return { command: full, args };
	const ownNode = `${folder}\\node.exe`;
	const exists = options.exists ?? ((file) => fs.existsSync(file));
	return {
		command: exists(ownNode) ? ownNode : "node",
		args: [full, ...args],
	};
}

/** Whether this computer has the Claude Code CLI (`claude --version` runs). */
export async function claudeCodeInstalled(
	options: Pick<ClaudeCodeOnComputer, "env" | "bin"> = {},
): Promise<string | null> {
	const env = options.env ?? process.env;
	const bin = options.bin ?? claudeCodeBinary(env);
	return new Promise((resolve) => {
		const launch = claudeLaunch(bin, ["--version"]);
		if ("error" in launch) return resolve(null);
		const child = spawn(launch.command, launch.args, {
			env,
			windowsHide: true,
			stdio: ["ignore", "pipe", "ignore"],
		});
		let out = "";
		const timer = setTimeout(() => {
			child.kill();
			resolve(null);
		}, 10_000);
		child.stdout?.on("data", (chunk: Buffer) => {
			out += chunk.toString("utf8");
		});
		child.on("error", () => {
			clearTimeout(timer);
			resolve(null);
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			resolve(
				code === 0 ? out.trim().split("\n")[0]?.slice(0, 80) || "claude" : null,
			);
		});
	});
}

/**
 * Whether Claude Code is signed in here: `claude auth status --json` (no
 * credential is read; only its `loggedIn` boolean is kept). null when it
 * cannot be told (an older CLI without `auth status`, a timeout).
 */
export async function claudeCodeSignedIn(
	options: Pick<ClaudeCodeOnComputer, "env" | "bin"> = {},
): Promise<boolean | null> {
	const env = options.env ?? process.env;
	const bin = options.bin ?? claudeCodeBinary(env);
	return new Promise((resolve) => {
		const launch = claudeLaunch(bin, ["auth", "status", "--json"]);
		if ("error" in launch) return resolve(null);
		const child = spawn(launch.command, launch.args, {
			env,
			windowsHide: true,
			stdio: ["ignore", "pipe", "ignore"],
		});
		let out = "";
		const timer = setTimeout(() => {
			child.kill();
			resolve(null);
		}, 10_000);
		child.stdout?.on("data", (chunk: Buffer) => {
			out += chunk.toString("utf8").slice(0, 20_000);
		});
		child.on("error", () => {
			clearTimeout(timer);
			resolve(null);
		});
		child.on("close", () => {
			clearTimeout(timer);
			resolve(claudeAuthFromStatus(out));
		});
	});
}

/** Where this computer keeps each chat's Claude Code session id. */
function sessionFile(env: NodeJS.ProcessEnv, chatId: string) {
	return path.join(
		env.YTIMESY_STATE_DIR ?? path.join(env.HOME ?? os.homedir(), ".ytimesy"),
		"claude-sessions",
		`${chatId.replace(/[^0-9a-f-]/gi, "")}.json`,
	);
}

function readSessionId(env: NodeJS.ProcessEnv, chatId: string) {
	try {
		const value = JSON.parse(
			fs.readFileSync(sessionFile(env, chatId), "utf8"),
		) as { sessionId?: unknown };
		return isClaudeCodeSessionId(value.sessionId) ? value.sessionId : null;
	} catch {
		return null;
	}
}

function saveSessionId(env: NodeJS.ProcessEnv, chatId: string, id: string) {
	const file = sessionFile(env, chatId);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, JSON.stringify({ sessionId: id }), { mode: 0o600 });
}

/**
 * The chat goes on with another model: Claude's own session misses what that
 * one does, so a later Claude turn starts from the chat's history instead.
 */
export function forgetClaudeSession(env: NodeJS.ProcessEnv, chatId: string) {
	fs.rmSync(sessionFile(env, chatId), { force: true });
	fs.rmSync(recipeFile(env, chatId), { force: true });
}

const recipeFile = (env: NodeJS.ProcessEnv, chatId: string) =>
	sessionFile(env, chatId).replace(/\.json$/, ".start.json");

/** The environment a CLI of a local chat gets: a dead tool server costs seconds, not half a minute. */
const withMcpTimeout = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
	...env,
	MCP_TIMEOUT: env.MCP_TIMEOUT || String(LOCAL_MCP_TIMEOUT_MS),
});

/**
 * Starts the chat's CLI ahead, while the person types: it connects to its tool
 * servers and waits. No message is sent and no model is asked. It is started as
 * the chat's last turn started its own; the next turn takes it only when that
 * is still right (local-claude-kept.ts).
 *
 * A new chat has no turn before (`newIn`: the folder it will run in). It is
 * started as that folder's last chat was, in the worktree its first turn would
 * make; both go again when no message comes.
 */
export async function startClaudeAhead(
	chatId: string,
	picked: { readonly model: string; readonly reasoning?: string },
	options: Pick<
		ClaudeCodeOnComputer,
		"env" | "bin" | "allowed" | "background" | "kept" | "chatBranch"
	> & { readonly newIn?: string },
): Promise<boolean> {
	const { background, kept, newIn } = options;
	if (!background || !kept) return false;
	const pick = JSON.stringify([newIn, picked.model, picked.reasoning]);
	kept.endOtherPick(chatId, pick);
	if (kept.busy(chatId)) return false;
	const base = { ...(options.env ?? process.env) };
	const own = readClaudeRecipe(recipeFile(base, chatId));
	const isNew = Boolean(newIn) && !own && !readSessionId(base, chatId);
	const last = isNew
		? lastClaudeRecipe(
				path.dirname(recipeFile(base, chatId)),
				(one, id) =>
					one.folder === newIn &&
					one.model === picked.model &&
					effortOf(one.args) ===
						localClaudeEffortArgs({ reasoning: picked.reasoning })[1] &&
					// A chat of its own: not a side chat, which works in its lead's worktree.
					one.cwd === chatWorktreePlace(one.repository, id).directory,
			)
		: null;
	const recipe = own ?? last;
	const sessionId = isNew ? null : (recipe?.sessionId ?? null);
	let cwd = recipe?.cwd ?? "";
	const usable = () =>
		recipe !== null &&
		!claudeStartsHeld() &&
		!kept.busy(chatId) &&
		!background.running(chatId).length &&
		readSessionId(base, chatId) === sessionId &&
		options.allowed(recipe.folder) &&
		(isNew || fs.existsSync(cwd));
	const no = (why: string) => {
		debugStep("claude:not-ahead", { why });
		return false;
	};
	if (!recipe) return no("never started here");
	if (!usable()) return no("not now");
	const effort = localClaudeEffortArgs({ reasoning: picked.reasoning })[1];
	if (recipe.model !== picked.model || effortOf(recipe.args) !== effort)
		return no("another model or effort");
	if (await kept.lowMemory()) return no("low memory");
	const unused = () => void dropPreparedWorktree(chatId, base);
	if (isNew) {
		const made = await prepareChatWorktree(
			recipe.folder,
			chatId,
			base,
			options.chatBranch,
		);
		if (!made) return no("no worktree ahead");
		cwd = made.directory;
	}
	const server = await startLoopbackMcp({
		tools: {},
		listed: recipe.tools,
		filePrefix: "ytimesy-browser-mcp",
	});
	const bin = options.bin ?? claudeCodeBinary(base);
	const env = { ...base, ...recipe.env };
	const launch = claudeLaunch(bin, [
		...recipe.args,
		...(sessionId ? ["--resume", sessionId] : []),
		"--mcp-config",
		server.configFile,
		"--append-system-prompt",
		withNotes(recipe.prompt, recipe.memory),
	]);
	const key = claudeKey({
		bin,
		args: recipe.args,
		prompt: recipe.prompt,
		tools: recipe.tools,
		cwd,
		repository: recipe.repository,
		env,
	});
	// The message may have been sent meanwhile: its turn starts its own.
	if ("error" in launch || !usable()) {
		void server.close();
		// Its turn, if one began, took the worktree.
		if (!kept.busy(chatId)) unused();
		return false;
	}
	const child = spawn(launch.command, launch.args, {
		cwd,
		env,
		detached: process.platform !== "win32",
		windowsHide: true,
		stdio: ["pipe", "pipe", "pipe"],
	});
	const running = claudeProcess(child);
	background.track({ chatId, child, marker: server.configFile });
	kept.hold({
		chatId,
		process: running,
		server,
		key,
		sessionId,
		cwd,
		env,
		memory: recipe.memory,
		ahead: true,
		...(isNew ? { newChat: { picked: pick, unused } } : {}),
	});
	debugStep("claude:started-ahead", {});
	return true;
}

const effortOf = (args: readonly string[]) =>
	args[args.indexOf("--effort") + 1 || -1];

/** The appended system prompt with the list of the memory notes at its end. */
const withNotes = (prompt: string, index: string) =>
	index ? `${prompt}\n\n${index}` : prompt;

/** Ends the CLI and everything it started. */
export function stop(child: ChildProcess) {
	if (!child.pid || child.exitCode !== null) return;
	try {
		if (process.platform === "win32")
			spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
				stdio: "ignore",
				windowsHide: true,
			});
		else process.kill(-child.pid, "SIGTERM");
	} catch {
		child.kill("SIGTERM");
	}
}

/** The first Claude Code build whose `--prompt-suggestions` ytimesy was tested with. */
export const CLAUDE_CODE_SUGGESTIONS_VERSION = [2, 1, 321] as const;

/** Whether `claude --version`'s line names a build that takes the flag: an older one refuses it. */
export function claudeCodeSuggests(version: string | null) {
	const parts = /^(\d+)\.(\d+)\.(\d+)/
		.exec(version ?? "")
		?.slice(1)
		.map(Number);
	if (!parts) return false;
	for (const [index, least] of CLAUDE_CODE_SUGGESTIONS_VERSION.entries())
		if (parts[index] !== least) return parts[index] > least;
	return true;
}

/** A CLI still writing a suggestion after its answer: one per chat, ended by the next turn. */
const suggesting = new Map<string, ChildProcess>();

/** The CLI prints its first line within seconds; silence this long means it is stuck. */
export const CLAUDE_CODE_START_BOUND_MS = 120_000;

/**
 * Runs one turn of a local chat on Claude Code, start to finalize. Returns
 * how the turn settled. Whatever goes wrong before or around the CLI ends the
 * turn with a line in the chat: a throw here would be swallowed by the runner
 * and leave the chat on "Starting…" until the server's sweeper failed it.
 */
export async function runClaudeCodeOnComputer(
	session: TurnBoxTurnSession,
	options: ClaudeCodeOnComputer,
): Promise<"completed" | "failed" | "cancelled"> {
	let cut: CutTurn | undefined;
	const ended = options.kept?.begin(session.turn.session_id);
	try {
		await untilClaudeMayStart();
		let first = await runClaudeCodeTurn(session, options);
		// The kept CLI did not read the message: nothing happened yet.
		if (first === "unread") first = await runClaudeCodeTurn(session, options);
		if (first === "unread") return "failed";
		if (typeof first === "string") return first;
		cut = first;
		const second = await runClaudeCodeTurn(session, options, cut);
		return typeof second === "string" && second !== "unread"
			? second
			: "failed";
	} catch (error) {
		// The turn is another runner's now: nothing to write.
		if (error instanceof TurnBoxLeaseLost) throw error;
		const message =
			error instanceof DeviceWorkspaceFailure
				? error.message
				: "Claude Code could not start on this computer. Send again.";
		const history = cut ?? (await session.history().catch(() => null));
		const saved = await session
			.finalize(
				"failed",
				[
					...((history?.items ?? []) as SessionItem[]),
					{
						kind: "error",
						id: SessionItemId(`${session.turn.id}:error`),
						message,
					},
				],
				(history?.messages ?? []) as ModelMessage[],
			)
			.catch(() => null);
		return saved === "cancelled" ? "cancelled" : "failed";
	} finally {
		ended?.();
	}
}

/**
 * The tokens a turn had used before this run of the CLI: the interrupted run's,
 * or those of the plan it switched from. Nothing otherwise: a run read again
 * from its start counts itself again.
 */
function usedBefore(
	items: readonly SessionItem[],
	interrupted: boolean,
): ApiTokenUsage | null {
	for (const item of [...items].reverse()) {
		if (item.kind === "userMessage")
			return (interrupted ? item.apiUsage : null) ?? null;
		if (
			!interrupted &&
			item.kind === "modelSwitch" &&
			item.state === "switched"
		)
			return item.usageBefore ?? null;
	}
	return null;
}

/** A turn whose CLI was interrupted from outside: it goes on once, in the same Claude session. */
type CutTurn = {
	readonly items: readonly SessionItem[];
	readonly messages: readonly ModelMessage[];
	/** Where the next run's lines count from: their ids never meet the first run's. */
	readonly offset: number;
};

/** What was shown when it was cut off: no step still runs, and nobody refused the last one. */
function cutItems(items: readonly SessionItem[], turnId: string) {
	return items.map((item): SessionItem => {
		if (!item.id.startsWith(`${turnId}:`)) return item;
		const closed =
			(item as { status?: unknown }).status === "inProgress"
				? ({ ...item, status: "failed" } as SessionItem)
				: item;
		return "output" in closed &&
			String(closed.output).includes("The user doesn't want to proceed")
			? ({
					...closed,
					output: "Interrupted before it finished.",
				} as SessionItem)
			: closed;
	});
}

async function runClaudeCodeTurn(
	session: TurnBoxTurnSession,
	options: ClaudeCodeOnComputer,
	cut?: CutTurn,
): Promise<"completed" | "failed" | "cancelled" | "unread" | CutTurn> {
	const turn = session.turn;
	const baseEnv = { ...(options.env ?? process.env) };
	const history = await session.history();
	let items = [...(cut?.items ?? (history.items as SessionItem[]))];
	const messages = [...(cut?.messages ?? (history.messages as ModelMessage[]))];
	let worktree: Awaited<ReturnType<typeof ensureChatWorktree>> | undefined;
	let owner: AgentSessionRecord | null = null;
	/** What a writer's report needs to bring its files to its lead; a reader's is its words. */
	const writerReport = () =>
		owner?.agentRole === "writer" && worktree
			? { owner, items, env: baseEnv, directory: worktree.directory }
			: undefined;
	const fail = async (
		message: string,
		needs?: "claude-code-sign-in" | "continue",
	) => {
		items = [
			...items,
			{
				kind: "error",
				id: SessionItemId(`${turn.id}:error`),
				message,
				...(needs ? { needs } : {}),
			},
		];
		await fileHelperReport(session, "failed", message, writerReport());
		const saved = await session.finalize("failed", items, messages);
		return saved === "cancelled" ? "cancelled" : ("failed" as const);
	};

	// The id reaches a command line on this computer: a plain model name only.
	if (!isSafeLocalModelId(turn.model_id))
		return fail("That model name is not one Claude Code can be started with.");
	/** Where this chat's CLI waits between its messages; a helper's never does. */
	const kept = options.background ? options.kept : undefined;
	// A computer's Y² (docs/local-execution.md): the same CLI, but with Y²'s
	// tools and prompt, no repository and none of the CLI's own tools.
	let dirty = false;
	let ySquared: ClaudeYSquared | null = null;
	try {
		ySquared = await startClaudeYSquared(session, {
			env: baseEnv,
			items: () => items,
			onCall: (call) => {
				items = applyApiProgress(
					items,
					turn.id,
					call.phase === "start"
						? {
								type: "tool-call",
								id: call.id,
								name: call.name,
								input: call.input,
							}
						: {
								type: "tool-result",
								id: call.id,
								name: call.name,
								output: call.output,
								...(call.failed ? { failed: true } : {}),
							},
				);
				dirty = true;
			},
		});
	} catch (error) {
		if (error instanceof ClaudeYSquaredRefused) return fail(error.message);
		throw error;
	}
	const closeYSquared = () => void ySquared?.close();
	let folder: string | null = null;
	let workingDirectory: string;
	let env: NodeJS.ProcessEnv;
	if (ySquared) {
		workingDirectory = ySquared.cwd;
		env = { ...baseEnv, ...ySquared.env };
	} else {
		const [placement, own] = await Promise.all([
			session.port("devicePlacement", {}) as Promise<{
				folder: string | null;
			}>,
			ownChat(session),
		]);
		folder = placement.folder;
		owner = own;
		if (!folder || !options.allowed(folder))
			return fail(
				"This computer did not pick this chat's folder. Add it in Settings › This computer, then send again.",
			);
		try {
			await assertFolderAccess(folder);
		} catch (error) {
			if (error instanceof LocalFolderRefused) return fail(error.message);
			throw error;
		}
		const checkout = owner
			? await helperCheckout(folder, owner, baseEnv)
			: null;
		// The app's own folders (the mods folder) are edited live, never in a worktree copy.
		worktree = checkout
			? { repository: path.resolve(folder), directory: checkout, branch: "" }
			: options.worksInPlace?.(folder)
				? {
						repository: path.resolve(folder),
						directory: path.resolve(folder),
						branch: "",
						inPlace: true,
					}
				: await ensureChatWorktree(
						folder,
						turn.session_id,
						baseEnv,
						{
							allowed: options.allowed,
							confirmed: await lastMessageConfirmsGitSetup({
								history: async () => ({ items }),
							}),
							firstTurn: await isFirstUserTurn({
								history: async () => ({ messages }),
							}),
							commitAuthor: portCommitAuthor(session),
						},
						options.chatBranch,
					);
		workingDirectory = worktree.directory;
		const home = baseEnv.HOME ?? baseEnv.USERPROFILE ?? os.homedir();
		// The agent's pushes to the default branch wait for the user's approval.
		env = {
			...baseEnv,
			...(await localGitGuard(
				path.join(home, ".ytimesy", "git-hooks"),
				baseEnv,
			)),
			YTIMESY_ALLOW_DEFAULT_PUSH: options.allowDefaultPush?.(folder)
				? "1"
				: "0",
		};
	}
	const side = Boolean(owner && isSideChat(owner));
	// While Main's turn runs, a side turn reads the shared checkout but does not write it (as api-turn.ts).
	const beside =
		side && owner?.parentSessionId
			? ((await session
					.port("sessionMetadata", { sessionId: owner.parentSessionId })
					.catch(() => null)) as AgentSessionRecord | null)
			: null;
	const readOnly =
		isReaderRole(owner?.agentRole) || sideChatReadOnly(beside?.turnStatus);
	const resume = readSessionId(baseEnv, turn.session_id);
	// A request the person stopped has no answer after it: it is not asked again
	// with the new message, and the model is told once that it did not finish.
	const { messages: asked, unfinished } = withoutUnfinishedRequests(
		(ySquared
			? await ySquared.messages(messages).catch(() => messages)
			: messages) as readonly { role: string; content: unknown }[],
	);
	const request = claudeCodePrompt(asked, Boolean(resume));
	/** The person asked to compact: Claude Code's own command, sent as it is. */
	const compacts = Boolean(resume) && isCompactCommandText(request);
	const prompt = compacts
		? COMPACT_COMMAND_TEXT
		: unfinished && request.trim()
			? `${UNFINISHED_REQUEST_NOTE}\n\n${request}`
			: request;
	if (!prompt.trim()) {
		closeYSquared();
		return fail("There was no message for Claude Code.");
	}

	const background = options.background;
	const left = background?.running(turn.session_id) ?? [];
	const bin = options.bin ?? claudeCodeBinary(baseEnv);
	const args = [
		"-p",
		"--output-format",
		"stream-json",
		"--verbose",
		"--model",
		turn.model_id,
		// Its input stays open: a message sent now reaches the running turn, and a
		// command left running can be stopped alone (local-claude-background.ts).
		...(background
			? ["--input-format", "stream-json", "--replay-user-messages"]
			: []),
		// Its words as it writes them (claude-live-words.ts). A message it read is
		// also repeated at once with it, not only when its whole answer is written.
		"--include-partial-messages",
		// As the agent's own tools do here: it works in the chat's worktree.
		// (Y²'s tools are all its own MCP ones: nothing else is on.)
		"--permission-mode",
		"bypassPermissions",
		...(ySquared?.args ?? []),
	];
	// The tools and settings the cloud's turn has too (local-claude-config.ts):
	// ytimesy's own tools over MCP, the same built-in tools switched off, and the
	// person's own Claude settings kept unless they turned that off.
	// Delegation: ytimesy's `agent` and `agent_send` replace Claude's own Task
	// tool when this chat's helpers can be started (local-delegation.ts).
	const delegationAbort = new AbortController();
	/** Which conversation it goes on with. A CLI kept for its commands still writes to its session: go on in a copy. */
	const sessionArgs = resume
		? ["--resume", resume, ...(left.length ? ["--fork-session"] : [])]
		: [];
	/** What only this start has: its server, and what it is told of ytimesy. */
	let startArgs: string[] = [];
	const turnReasoning = (turn as { settings?: { reasoning?: string } }).settings
		?.reasoning;
	const delegation: ToolSet =
		!ySquared && worktree && !worktree.inPlace
			? await localDelegationTools({
					session,
					env: baseEnv,
					worktree,
					items: () => items,
					signal: delegationAbort.signal,
					...(turnReasoning ? { reasoning: turnReasoning } : {}),
				}).catch(() => ({}))
			: {};
	// Its own model, as our own agent's turn has it (own-model.ts).
	const ownModelTools: ToolSet =
		!ySquared &&
		worktree &&
		owner &&
		!isSideChat(owner) &&
		owner.agentRole !== "checker"
			? localOwnModelTools({
					session,
					delegation,
					helper: Boolean(owner.parentSessionId),
					modelId: localRouteId("claude-code", turn.model_id),
					...(turnReasoning ? { reasoning: turnReasoning } : {}),
				})
			: {};
	// Moving this chat to the cloud: the same tool, approval and native
	// question as our own agent's turn (deviceMoveForTurn, chatMoveTools).
	const rootChat = Boolean(owner) && !owner?.parentSessionId;
	const wakeableHelper =
		owner !== null && helperMayWake(owner) && canWakeHelper(session);
	const moveTools: ToolSet =
		!ySquared && worktree
			? chatMoveTools({
					rootChat,
					turnId: turn.id,
					ports: deviceMoveForTurn(session, { ...options, env: baseEnv }),
				})
			: {};
	// Waking this chat, or this helper, later: the same tool as our own agent's. Its commands are ytimesy's own background commands.
	const wakeTools: ToolSet =
		session.localWakes && worktree && !ySquared && (rootChat || wakeableHelper)
			? chatWakeTools({
					helper: wakeableHelper,
					answer: async (input) =>
						(await session.port("wakes", { input })) as string,
					items: () => items,
					commandTools: apiAgentCommandTools({
						workspace: async () => ({
							machines: localWorkspaceMachines({ env }),
							vm: localWorkspaceId(worktree.directory),
							cwd: worktree.directory,
						}),
						sessionId: turn.session_id,
						turnId: turn.id,
						readOnly,
						signal: delegationAbort.signal,
						once: (_id, run) => run(),
					}),
				})
			: {};
	// Its own commands of earlier turns: this turn's CLI did not start them.
	const stopTools: ToolSet =
		background && !ySquared
			? stopCommandTools({
					running: () => background.running(turn.session_id),
					stop: (id) => background.stop(id),
				})
			: {};
	// The project's other threads: the same two tools as our own agent's root chat.
	const threadTools: ToolSet =
		!ySquared && worktree && rootChat && owner && !isSideChat(owner)
			? threadPeerTools({
					read: async (id) =>
						(await session.port(
							"peerThread",
							id === undefined ? {} : { id },
						)) as string,
					send: async (message) =>
						(await session.port("peerSend", message)) as PeerSendAnswer,
					exchange: () => exchangeOfTurn(items),
				})
			: {};
	// Bash alone for files, as in the cloud, with view_image for pictures. The
	// file tools stay where the person's own rules are about them, and on Windows,
	// where the CLI may have no Bash.
	const viewImage: ToolSet =
		!ySquared &&
		process.platform !== "win32" &&
		!claudeFileToolRules({
			env: baseEnv,
			cwd: workingDirectory,
			userSettings: claudeUserSettingsOn(baseEnv),
		})
			? localViewImageTools({
					cwd: workingDirectory,
					home: baseEnv.HOME ?? os.homedir(),
				})
			: {};
	const claudeConfig = localClaudeConfig({
		offered: ySquared
			? []
			: [
					...LOCAL_YTIMESY_TOOLS,
					...Object.keys(viewImage),
					...Object.keys(delegation),
					...(CHANGE_MODEL_TOOL in ownModelTools ? [CHANGE_MODEL_TOOL] : []),
					...Object.keys(moveTools),
					...Object.keys(wakeTools),
					...Object.keys(threadTools),
					...Object.keys(stopTools),
				],
		userSettings: claudeUserSettingsOn(baseEnv),
		readOnly,
	});
	if (!ySquared)
		args.push(
			...localClaudeConfigArgs(claudeConfig),
			// The effort chosen in the picker, as the cloud passes it.
			...localClaudeEffortArgs((turn as { settings?: unknown }).settings),
		);
	// The built-in browser and the canvas, as MCP tools on one loopback server
	// for this turn only (a chat's visuals: the same canvas tool, card and
	// panel as the harness route, kept in this computer's store).
	const browserTurn = ySquared
		? undefined
		: options.browser?.turn(turn.session_id, turn.id);
	const canvas: ToolSet = worktree
		? {
				...canvasTools({
					items: () => items,
					workspace: async () => ({
						machines: localWorkspaceMachines({ env: baseEnv }),
						vm: localWorkspaceId(worktree.directory),
						cwd: worktree.directory,
						branch: worktree.branch,
						chatId: turn.session_id,
					}),
				}),
				// An inline page: drawn for the CLI where the app can, shown above the reply.
				...htmlRenderTools({
					...(options.htmlPreview ? { preview: options.htmlPreview } : {}),
				}),
			}
		: {};
	// Memory on this computer: the same tools as the harness route, as MCP
	// tools on the same loopback server; the index of the notes rides in the
	// system prompt under its guard line (data, never instructions).
	let memoryTools: ToolSet = {};
	let memoryPrompt = "";
	/** The list of the notes, picked for this message: a CLI that runs already is told of a change. */
	let memoryIndex = "";
	if (options.memoryDir && !ySquared && localMemoryEnabled(options.memoryDir))
		try {
			const project = await localChatProject(folder, baseEnv);
			const core = localChatMemoryCore({
				memoryDir: options.memoryDir,
				chatId: turn.session_id,
				project,
			});
			const named = (name: string) => `mcp__${CLAUDE_CODE_MCP_SERVER}__${name}`;
			memoryTools = memoryCoreTools(core);
			memoryIndex =
				localMemoryPart(await core.indexView(latestUserText(items))) ?? "";
			memoryPrompt = localMemoryInstructions(
				{ project: project?.fullName ?? null },
				named,
			);
		} catch {
			// No memory this turn; the turn itself is unaffected.
			memoryTools = {};
			memoryIndex = "";
		}
	// request_push_approval: the git guard refuses the agent's push to the
	// default branch and tells it to call this tool, which posts the card (a
	// chat on this computer answers it from the app: local-push-requests.ts).
	const pushApproval: ToolSet = worktree
		? pushApprovalTools({
				userId: turn.user_id,
				projectId: "",
				sessionId: turn.session_id,
				requests: devicePushRequests({
					port: (op, args) => session.port(op, args),
					take: () => takeRefusedPush(worktree?.directory),
					markRequested: async (requestId) =>
						(await session.port("deviceMarkPushRequested", {
							requestId,
						})) as boolean,
				}),
				countCommits: async (oldId, newId) => {
					try {
						const counted = await runGit(
							worktree.directory,
							/^0+$/.test(oldId)
								? ["rev-list", "--count", newId]
								: ["rev-list", "--count", `${oldId}..${newId}`],
							baseEnv,
						);
						const count = Number(counted.trim());
						return Number.isInteger(count) ? count : null;
					} catch {
						return null;
					}
				},
			})
		: {};
	// Opt-in computer use: the same tools and guidance as the harness route (local-computer-use.ts).
	const computerTurn = startComputerTurnForClaude({
		link: options.computer,
		chatId: turn.session_id,
		turnId: turn.id,
		origin: options.origin ?? "remote",
		ySquared: Boolean(ySquared),
	});
	// Changing the app itself: the app's app_customize when it offers it, else the Customize card.
	let changedTheApp = false;
	const checks = options.customize;
	const customize = await appCustomizeForClaude(
		options.extraTools,
		checks && !ySquared
			? {
					customize: checks,
					turnId: turn.id,
					changed: () => {
						changedTheApp = true;
					},
				}
			: undefined,
	);
	// A chat in the mods folder edits it directly: checked for the whole turn.
	const editsModsFolder = Boolean(
		checks && worktree && checks.owns(worktree.directory),
	);
	if (checks && editsModsFolder)
		await checks.start(turn.id).catch(() => undefined);
	const seeing = Boolean(checks && APP_CUSTOMIZE_TOOL in customize);
	let browserServer: LocalBrowserMcp | undefined;
	const served: LoopbackTurn = {
		tools: {
			...(browserTurn ? browserToolsForClaude(browserTurn) : {}),
			...viewImage,
			...canvas,
			...customize,
			...(checks && seeing
				? {
						[LOOK_TOOL.name]: lookTool(checks),
						[INSPECT_TOOL.name]: inspectTool(checks),
					}
				: {}),
			...memoryTools,
			...askUserTools(),
			...pushApproval,
			...moveTools,
			...wakeTools,
			...threadTools,
			...stopTools,
			...ownModelTools,
			...delegation,
			...computerTurn?.tools,
		},
		untimed: [MOVE_TO_CLOUD_TOOL],
		onCall: (call) => {
			items = applyApiProgress(
				items,
				turn.id,
				call.phase === "start"
					? {
							type: "tool-call",
							id: call.id,
							name: call.name,
							input: call.input,
						}
					: {
							type: "tool-result",
							id: call.id,
							name: call.name,
							output: call.output,
							...(call.failed ? { failed: true } : {}),
						},
			);
			dirty = true;
		},
	};
	const named = (name: string) => `mcp__${CLAUDE_CODE_MCP_SERVER}__${name}`;
	const toldPrompt = ySquared
		? ""
		: [
				claudeConfig.toolsPrompt,
				side
					? `${sideChatInstructions()} ${
							readOnly
								? "Main is working right now, so only read: change nothing in this checkout."
								: "Main is idle right now."
						}`
					: "",
				readOnly && !side ? READ_ONLY_HELPER_LINE : "",
				browserTurn ? localVisualQaInstructions(named) : "",
				CANVAS_TOOL in canvas ? canvasInstructions(named(CANVAS_TOOL)) : "",
				HTML_RENDER_TOOL in canvas
					? htmlRenderInstructions({
							preview: named(HTML_PREVIEW_TOOL),
							render: named(HTML_RENDER_TOOL),
						})
					: "",
				APP_CUSTOMIZE_TOOL in customize
					? appCustomizeInstructions(
							named(APP_CUSTOMIZE_TOOL),
							seeing ? named(LOOK_TOOL.name) : null,
							seeing ? named(INSPECT_TOOL.name) : null,
						)
					: customizeInstructions(named(OPEN_CUSTOMIZE_TOOL)),
				// Inline artifacts need no tool: the guidance is there whether or not the canvas is.
				artifactInstructions(),
				computerTurn?.instructions(named) ?? "",
				memoryPrompt,
			]
				.filter(Boolean)
				.join("\n");
	// Asked for by the page that sent this message (next-suggestion.ts).
	const suggest =
		apiTurnSettings(turn.settings).suggest === true &&
		claudeCodeSuggests(
			await Promise.race([
				installedClaudeVersion(
					bin,
					options.detectVersion ??
						(() => claudeCodeInstalled({ env: baseEnv, bin })),
				),
				new Promise<null>((resolve) =>
					setTimeout(resolve, 2_000, null).unref(),
				),
			]),
		);
	if (suggest) args.push("--prompt-suggestions", "true");
	const spawnEnv = ySquared
		? env
		: withMcpTimeout(
				// A helper wait (`wait: true`) may block ten minutes, and a move waits for
				// the person at the Mac's own question: the CLI's own limit on an MCP call
				// must be longer, as the cloud's run sets it.
				MOVE_TO_CLOUD_TOOL in moveTools
					? { ...env, MCP_TOOL_TIMEOUT: String(PERSON_CALL_MS) }
					: Object.keys(delegation).length
						? { ...env, MCP_TOOL_TIMEOUT: String(HELPER_CALL_MS) }
						: env,
			);
	// The mods folder's checks hang on this turn's own hook: such a CLI ends with its turn.
	const listed =
		kept && worktree && !ySquared && !editsModsFolder
			? await toolList(served.tools).catch(() => null)
			: null;
	/** How this turn's CLI is started, for the chat's next turn to compare. Read before the start: a later change counts. */
	const key =
		listed && worktree
			? claudeKey({
					bin,
					args,
					prompt: toldPrompt,
					tools: listed,
					cwd: workingDirectory,
					repository: worktree.repository,
					env: spawnEnv,
				})
			: null;
	/** The CLI that waited for this message, started just as this turn would. */
	const waiting =
		key && !cut && !left.length
			? ((await kept?.take(turn.session_id, { key, sessionId: resume })) ??
				null)
			: null;
	if (!waiting) kept?.end(turn.session_id);
	if (waiting) {
		browserServer = waiting.server;
		browserServer.serve(served);
	} else if (!ySquared) {
		try {
			browserServer = await startLoopbackMcp({
				...served,
				filePrefix: "ytimesy-browser-mcp",
				// Claude's own file edits in the mods folder (a Customize chat edits it directly).
				...(checks && seeing && editsModsFolder
					? {
							afterTool: (tool: string) =>
								checks.afterTool(turn.id, /edit/.test(tool) ? "edit" : tool),
						}
					: {}),
			});
			startArgs = [
				"--mcp-config",
				browserServer.configFile,
				...(browserServer.settingsFile
					? ["--settings", browserServer.settingsFile]
					: []),
				"--append-system-prompt",
				withNotes(toldPrompt, memoryIndex),
			];
		} catch {
			// No browser or canvas this turn; the turn itself is unaffected. Without
			// view_image the CLI keeps its own file tools.
			const off = args.indexOf("--disallowedTools") + 1;
			if (off)
				args[off] = claudeConfig.disallowedTools
					.filter(
						(name) =>
							!(CLAUDE_FILE_NATIVE_TOOLS as readonly string[]).includes(name) ||
							(readOnly &&
								(CLAUDE_EDIT_NATIVE_TOOLS as readonly string[]).includes(name)),
					)
					.join(",");
			browserTurn?.end();
			computerTurn?.end();
		}
	}
	const endTurnTools = () => {
		delegationAbort.abort();
		browserTurn?.end();
		computerTurn?.end();
	};
	const closeBrowser = () => {
		endTurnTools();
		void browserServer?.close();
		closeYSquared();
	};
	// A Claude Code outside the version ytimesy is tested with gets one plain
	// line in the chat, once per version. It never stops the turn.
	// Asked beside the launch, never before it: a CLI that does not answer
	// `--version` must not delay the turn.
	if (!ySquared)
		void installedClaudeVersion(
			bin,
			options.detectVersion ??
				(() => claudeCodeInstalled({ env: baseEnv, bin })),
		).then((installed) => {
			const versionNote =
				takeClaudeUpdatedLine() ?? claudeVersionNoteOnce(baseEnv, installed);
			if (!versionNote) return;
			items = [
				...items,
				{
					kind: "notice",
					id: SessionItemId(`${turn.id}:claude-version`),
					message: versionNote,
				},
			];
			dirty = true;
		});
	const earlier = suggesting.get(turn.session_id);
	if (earlier) stop(earlier);
	suggesting.delete(turn.session_id);
	const launch = claudeLaunch(bin, [...args, ...sessionArgs, ...startArgs]);
	if ("error" in launch) {
		closeBrowser();
		if (waiting) stop(waiting.process.child);
		return fail(launch.error);
	}
	// A Stop pressed while the turn was being set up: nothing starts.
	const before = await session.renew().catch(() => "ok" as const);
	if (before === "cancel" || before === "lost") {
		closeBrowser();
		if (waiting) stop(waiting.process.child);
		if (before === "lost") return "failed";
		const saved = await session.finalize("cancelled", items, messages);
		return saved === "completed" ? "completed" : "cancelled";
	}
	const running =
		waiting?.process ??
		claudeProcess(
			spawn(launch.command, launch.args, {
				cwd: workingDirectory,
				env: spawnEnv,
				detached: process.platform !== "win32",
				windowsHide: true,
				stdio: ["pipe", "pipe", "pipe"],
			}),
		);
	const { child, exited } = running;
	running.forgetStderr();
	const asks = cut ? PICK_UP_NOTE : prompt;
	const sentPrompt =
		resume && left.length && !compacts
			? `${stillRunningNote(left)}\n\n${asks}`
			: waiting && waiting.memory !== memoryIndex && !compacts
				? `${memoryNote(memoryIndex)}\n\n${asks}`
				: asks;
	/** The notes this CLI knows of from here on (Claude Code's own commands are sent bare). */
	const knownMemory = waiting && compacts ? waiting.memory : memoryIndex;
	const promptId = randomUUID();
	background?.track({
		chatId: turn.session_id,
		child,
		marker: browserServer?.configFile ?? "",
	});
	// The CLI process is live work for the turn's silence bound until it exits.
	const releaseChild = session.holdWork?.() ?? (() => undefined);
	debugStep(waiting ? "claude:reused" : "claude:spawned", {
		turn: turn.id.slice(0, 8),
	});

	let cancelled = false;
	let lost = false;
	const tools = new Map<string, string>();
	let offset = cut?.offset ?? 0;
	let result: { ok: boolean; text: string } | null = null;
	let apiError = "";
	let signedOut = false;
	let contextTokens: number | null = null;
	// What this turn used before this run: the CLI counts its own run only.
	let turnUsage: ApiTokenUsage | null = usedBefore(items, Boolean(cut));
	let contextWindow: number | null = null;
	/** The windows the run's result named: the count asked for after it may not. */
	let contextWindows: Readonly<Record<string, number>> | undefined;
	let compactEnded = false;
	/** Claude Code counted its own context this turn: that reading stands over ours. */
	let counted = false;
	let askedAt = 0;
	let uncounted: ReturnType<typeof setTimeout> | undefined;
	const showContext = (context: ClaudeContext) => {
		items = applyApiProgress(items, turn.id, {
			type: "context",
			compacting: false,
			context,
		});
		dirty = true;
	};
	/** Our own reading, when Claude Code gives none (an older one, or no open input). */
	const showOwnReading = () => {
		clearTimeout(uncounted);
		uncounted = undefined;
		if (counted || contextTokens === null) return;
		showContext({
			last: { totalTokens: contextTokens },
			modelContextWindow: contextWindow,
		});
	};
	/** The questions this turn asked the CLI: an answer to an earlier turn's is not its. */
	const questions = new Set<string>();
	/** The count asked for with the answer, and who waits for it. */
	let lastCount = "";
	let countedLast = () => {};
	const askContext = (now = false) => {
		if (!background || !child.stdin?.writable) return;
		if (!now && Date.now() - askedAt < CONTEXT_ASK_MS) return;
		askedAt = Date.now();
		const id = randomUUID();
		questions.add(id);
		if (now) lastCount = id;
		child.stdin.write(claudeContextRequest(id));
	};
	/** What it still connects to, asked while it has not begun. */
	let begun = false;
	const askConnecting = () => {
		if (begun || !background || !child.stdin?.writable) return;
		if (Date.now() - spawnedAt < CONNECTING_AFTER_MS) return;
		const id = randomUUID();
		questions.add(id);
		child.stdin.write(
			`${JSON.stringify({ type: "control_request", request_id: id, request: { subtype: "mcp_status" } })}\n`,
		);
	};
	const spawnedAt = Date.now();
	const startBound = options.startBoundMs ?? CLAUDE_CODE_START_BOUND_MS;
	let heardFromCli = false;
	let silent = false;
	let suggestion: string | null = null;
	let answeredNow = () => {};
	const answeredLine = new Promise<void>((resolve) => {
		answeredNow = resolve;
	});
	let suggestionNow = () => {};
	const suggestionLine = new Promise<void>((resolve) => {
		suggestionNow = resolve;
	});
	/** Tasks the CLI runs beside its answer: it answers again when they end. */
	const openTasks = new Map<string, OpenTask>();
	const commands = new Map<string, string>();
	const trackTasks = (line: string) => {
		if (!line.includes('"task_')) return;
		try {
			const event = JSON.parse(line) as Record<string, unknown>;
			if (event.type !== "system" || typeof event.task_id !== "string") return;
			if (event.subtype === "task_started") {
				const toolUseId =
					typeof event.tool_use_id === "string" ? event.tool_use_id : null;
				openTasks.set(event.task_id, {
					toolUseId,
					// What the agent says it is for; the command itself is on its card.
					label: backgroundCommandLabel(
						String(event.description ?? "") ||
							(toolUseId && commands.get(toolUseId)) ||
							"",
					),
					startedAt: Date.now(),
				});
				// Announced after the answer: the CLI would not exit for it.
				if (result && background) answeredTurn();
			} else if (event.subtype === "task_notification")
				openTasks.delete(event.task_id);
		} catch {}
	};
	/** Messages written to the running CLI and not read by it yet, by the id they were written with. */
	const written = new Map<string, SteeredMessage>();
	/** Messages of the person the turn took while it ran. */
	const steered: { role: "user" | "assistant"; content: string }[] = [];
	const queued = background ? session.queuedSends : null;
	let taking = Boolean(queued);
	/** The CLI has read this turn's own message: before that nothing may overtake it. */
	let promptRead = false;
	/** Tool calls without a result yet: a message never cuts one off. */
	const openCalls = new Set<string>();
	/** (Read from the lines themselves: ytimesy's own tools have no event of their own.) */
	const trackCalls = (line: string) => {
		if (!queued || !line.includes('"tool_')) return;
		try {
			const event = JSON.parse(line) as {
				type?: string;
				parent_tool_use_id?: unknown;
				message?: { content?: unknown };
			};
			const content = event.message?.content;
			if (event.parent_tool_use_id || !Array.isArray(content)) return;
			for (const block of content) {
				if (event.type === "assistant" && block?.type === "tool_use")
					openCalls.add(String(block.id));
				else if (event.type === "user" && block?.type === "tool_result")
					openCalls.delete(String(block.tool_use_id));
			}
		} catch {}
	};
	const takeReleased = () => {
		if (!taking || !queued || !promptRead) return;
		for (const message of queued.released()) {
			if ([...written.values()].some(({ item }) => item.id === message.item.id))
				continue;
			const uuid = randomUUID();
			written.set(uuid, message);
			child.stdin?.write(inputLine(uuid, message.text, !openCalls.size));
		}
	};
	/** The CLI repeats a message as it reads it: only then is it the turn's, and no longer waiting. */
	const trackRead = (line: string) => {
		if ((promptRead && !written.size) || !line.includes('"isReplay"')) return;
		let uuid: unknown;
		try {
			uuid = (JSON.parse(line) as { uuid?: unknown }).uuid;
		} catch {
			return;
		}
		if (uuid === promptId) {
			promptRead = true;
			// What was sent now while the turn was being set up.
			takeReleased();
			return;
		}
		const message = written.get(String(uuid));
		if (!message) return;
		written.delete(String(uuid));
		clearTimeout(unreadTimer);
		items = [...words.cut(step.clear(items))];
		// What it had written when the message cut it is part of the conversation.
		const last = items.at(-1);
		if (last?.kind === "agentMessage" && last.text.trim())
			steered.push({ role: "assistant", content: last.text });
		steered.push({ role: "user", content: message.text });
		items = [
			...items,
			{ ...message.item, timing: { startedAt: Date.now() } } as SessionItem,
		];
		publish();
		queued?.taken(message.item.id);
	};
	/** The newest items, whoever asks: nothing older can land after them. */
	const publish = () => {
		dirty = false;
		session.publishProgress(items);
	};
	let unreadTimer: ReturnType<typeof setTimeout> | undefined;
	/** The CLI is not wanted after its answer (it did not read a message, or its commands may not run on). */
	let endCli = false;
	/** The CLI stays for the chat's next message when this turn ends well. */
	const stays = () =>
		Boolean(key && result?.ok && !endCli && !cancelled && !lost) &&
		running.alive();
	/** The CLI with an open input has answered: what is left decides how the turn ends. */
	const answeredTurn = () => {
		clearTimeout(answeredTimer);
		clearTimeout(unreadTimer);
		if (written.size) {
			// It reads the message next and answers again.
			unreadTimer = setTimeout(() => {
				taking = false;
				endCli = true;
				answeredNow();
			}, UNREAD_MESSAGE_MS);
			return;
		}
		taking = false;
		if (!openTasks.size && stays()) {
			answeredTimer = setTimeout(() => {
				if (openTasks.size || !lastCount) return answeredNow();
				// Its count of the context is the turn's too: nothing cuts it off here.
				countedLast = answeredNow;
				answeredTimer = setTimeout(
					answeredNow,
					CONTEXT_ANSWER_MS - PARK_GRACE_MS,
				);
			}, PARK_GRACE_MS);
			return;
		}
		if (!openTasks.size) {
			child.stdin?.end();
			if (suggest && result?.ok) answeredUnlessTasks();
			return;
		}
		answeredTimer = setTimeout(() => {
			if (openTasks.size) answeredNow();
			// The last one ended meanwhile: the CLI answers again, then exits.
			else child.stdin?.end();
		}, PARK_GRACE_MS);
	};
	let taskWait: ReturnType<typeof setTimeout> | undefined;
	/** Ends the wait for the CLI once its answer stands alone (no task left behind). */
	let answeredTimer: ReturnType<typeof setTimeout> | undefined;
	const answeredUnlessTasks = () => {
		clearTimeout(answeredTimer);
		// A task is announced right after the answer: look once it had the time to be.
		answeredTimer = setTimeout(() => {
			if (!openTasks.size) answeredNow();
		}, 500);
		answeredTimer.unref?.();
	};
	/** The answer as it is written; over once the turn is settled. */
	const words = createClaudeLiveWords(turn.id);
	/** What it does while there are no words. */
	const step = createClaudeLiveStep(turn.id);
	/** Its first thinking, and its first words, were shown. */
	const begunShowing = new Set<string>();
	/** Every write stores the chat's items: the words go out in our own loop's windows. */
	const live = turnProgressWriter(
		async () => publish(),
		() => undefined,
	);
	let settled = false;
	let heardAt = Date.now();
	const reach = watchReach({
		probe: options.reach?.probe ?? claudeReachProbe(baseEnv),
		...(options.reach?.quietMs ? { quietMs: options.reach.quietMs } : {}),
		waiting: () => !settled && step.waiting(),
		heardAt: () => heardAt,
		changed: (gone) => {
			if (settled) return;
			const next = step.unreachable(items, gone);
			if (next === items) return;
			items = [...next];
			dirty = true;
		},
	});
	const take = (line: string) => {
		if (line.includes('"control_response"')) {
			const answered = [...questions].find((id) => line.includes(id));
			if (!answered) return;
			questions.delete(answered);
			const states = mcpServerStates(line);
			if (states) {
				if (begun || settled) return;
				const next = step.connecting(items, connectingServers(states));
				if (next === items) return;
				items = [...next];
				return publish();
			}
			if (answered === lastCount) {
				lastCount = "";
				queueMicrotask(countedLast);
			}
		}
		if (line.includes('"subtype":"init"')) begun = true;
		const at = String(offset);
		offset += line.length + 1;
		if (!settled) {
			const stepped = step.line(items, line);
			const written = words.line(stepped, line);
			if (written !== items) {
				items = [...written];
				// The first ones go out at once: they do not wait for the window
				// that the step before them opened.
				const kind = written === stepped ? null : items.at(-1)?.kind;
				if (kind && !begunShowing.has(kind)) {
					begunShowing.add(kind);
					live.offer(items);
				} else live.stream(items, live.window(items));
			}
		}
		trackTasks(line);
		trackCalls(line);
		trackRead(line);
		// It goes on after a result: what was written to it is being read.
		if (line.includes('"subtype":"init"')) clearTimeout(unreadTimer);
		for (const effect of claudeCodeEffects(line, at, {
			toolName: (id) => tools.get(id),
		})) {
			if (effect.kind === "session")
				saveSessionId(baseEnv, turn.session_id, effect.sessionId);
			else if (effect.kind === "event") {
				debugStep("claude:event", {
					type: effect.event.type,
					...(effect.event.type === "tool-call"
						? { name: effect.event.name }
						: {}),
				});
				if (effect.event.type === "tool-call") {
					tools.set(effect.event.id, effect.event.name);
					const command = (effect.event.input as { command?: unknown } | null)
						?.command;
					if (typeof command === "string")
						commands.set(effect.event.id, command);
				}
				// The error the CLI answers a call with when the person stopped it is
				// the stop, not a failure of the command: the chat does not show "Failed".
				const event =
					effect.event.type === "tool-result" &&
					effect.event.failed &&
					(cancelled || lost || session.wasStopped())
						? { ...effect.event, failed: false }
						: effect.event;
				dirty = true;
				if (event.type === "text-delta" || event.type === "reasoning-delta") {
					const taken = words.settle(
						items,
						event.type === "text-delta" ? "text" : "reasoning",
						event.text,
					);
					items = [...taken.items];
					if (taken.shown) continue;
				}
				items = applyApiProgress(items, turn.id, event);
			} else if (effect.kind === "compacting") {
				if (!effect.active) compactEnded = true;
				items = applyApiProgress(items, turn.id, {
					type: "context",
					compacting: effect.active,
				});
				dirty = true;
			} else if (effect.kind === "context") {
				// The composer's context ring: how full the window is after this
				// message (the window itself comes from the picked model).
				contextTokens = effect.totalTokens;
				askContext();
				if (!background) showOwnReading();
				else uncounted ??= setTimeout(showOwnReading, CONTEXT_ANSWER_MS);
			} else if (effect.kind === "context-usage") {
				counted = true;
				showContext(
					withReportedWindow(effect.context, effect.model, contextWindows),
				);
			} else if (effect.kind === "result") {
				debugStep("claude:result", { ok: effect.result.ok });
				// Resumed after a command of its was cut off, the CLI first ends a run
				// about that (usually empty), and answers the prompt seconds later:
				// until the prompt has its result, that one is not this turn's.
				if (
					effect.result.ok &&
					!result &&
					!(compacts && compactEnded) &&
					(effect.result.aboutTask ||
						(effect.result.turns === 0 && !effect.result.text))
				)
					continue;
				contextWindows = effect.result.contextWindows;
				// The run's own window, when the CLI names it, sizes the ring.
				if (effect.result.contextWindow && contextTokens !== null) {
					contextWindow = effect.result.contextWindow;
					showOwnReading();
				}
				// The CLI's token counts for the run (a turn that left a task running
				// answers twice: the counts of both results add up).
				if (effect.result.usage) {
					turnUsage = addApiTokenUsage(turnUsage, effect.result.usage);
					items = applyApiProgress(items, turn.id, {
						type: "usage",
						usage: turnUsage,
					});
					dirty = true;
				}
				result = { ok: effect.result.ok, text: effect.result.text };
				if (compacts && result.ok && !result.text.trim()) {
					result.text = COMPACTED_LINE;
					items = applyApiProgress(items, turn.id, {
						type: "text-delta",
						id: "compacted",
						text: result.text,
					});
					dirty = true;
				}
				askContext(true);
				if (effect.result.sessionId)
					saveSessionId(baseEnv, turn.session_id, effect.result.sessionId);
				// The CLI goes on to write its suggestion: the turn does not wait,
				// unless it also left a task running (it answers again when it ends).
				if (background) answeredTurn();
				else {
					if (suggest && effect.result.ok) answeredUnlessTasks();
					clearTimeout(taskWait);
					if (openTasks.size)
						taskWait = setTimeout(() => {
							if (!openTasks.size) return;
							endCli = true;
							answeredNow();
						}, options.taskWaitMs ?? CLAUDE_TASK_WAIT_MS);
				}
			} else if (effect.kind === "suggestion") {
				// (Before its own answer it is the last turn's.)
				if (!result) continue;
				suggestion = cleanNextSuggestion(effect.text);
				suggestionNow();
			} else if (effect.kind === "api-error") {
				apiError = effect.text;
				if (effect.signedOut) signedOut = true;
			}
		}
	};
	/** Who reads the CLI's lines: this turn, then whoever keeps the CLI after it. */
	let onLine = take;
	running.listen(
		(line) => onLine(line),
		() => {
			heardFromCli = true;
			heardAt = Date.now();
		},
	);
	if (background) running.write(inputLine(promptId, sentPrompt));
	else child.stdin?.end(sentPrompt);

	const stopTaking = queued?.onRelease(takeReleased);

	// Progress to the chat, and a Stop looked for, while Claude Code works.
	/** A CLI that waited must take the message at once: it did not, so the turn starts its own. */
	let unread = false;
	const watch = setInterval(() => {
		reach.tick();
		askConnecting();
		if (
			waiting &&
			!heardFromCli &&
			Date.now() - spawnedAt >
				(waiting.reviving
					? LOCAL_MCP_TIMEOUT_MS + KEPT_UNREAD_MS
					: (options.keptUnreadMs ?? KEPT_UNREAD_MS))
		) {
			unread = true;
			stop(child);
		}
		if (dirty) publish();
		void session.renew().then(
			(state) => {
				if (state === "cancel") cancelled = true;
				if (state === "lost") lost = true;
				if (cancelled || lost) {
					// A stopped turn stops its helpers' waiting calls too.
					delegationAbort.abort();
					stop(child);
				}
			},
			() => undefined,
		);
		// A CLI that prints nothing at all is stuck (a login prompt, a hung
		// start): end it, and the turn, with a reason.
		if (!heardFromCli && !silent && Date.now() - spawnedAt > startBound) {
			silent = true;
			stop(child);
		}
	}, options.pollMs ?? 1_000);
	const code = await Promise.race([exited, answeredLine.then(() => 0)]).finally(
		releaseChild,
	);
	debugStep("claude:exited", { code, stderr: running.stderr().slice(-300) });
	clearInterval(watch);
	clearTimeout(answeredTimer);
	clearTimeout(unreadTimer);
	clearTimeout(taskWait);
	taking = false;
	stopTaking?.();
	const keeps = stays() && !openTasks.size && !written.size && code === 0;
	if (keeps) endTurnTools();
	else closeBrowser();
	if (!keeps && running.rest()) take(running.rest());
	// Gone or silent before it read the message: nothing of it was done.
	if (waiting && !promptRead && !result && !cancelled && !lost) {
		debugStep("claude:kept-unread", { silent: unread });
		clearTimeout(uncounted);
		settled = true;
		live.supersede();
		stop(child);
		return "unread";
	}
	showOwnReading();
	settled = true;
	live.supersede();
	items = applyApiProgress(step.clear(items), turn.id, {
		type: "finish",
		inputTokens: null,
		outputTokens: null,
		reason: cancelled || lost ? "error" : "stop",
	});
	// Its answer is done and commands of it run on: the CLI is kept for them.
	const answered = result as { ok: boolean } | null;
	let parkedCli: ReturnType<LocalClaudeBackground["park"]> | null = null;
	if (
		background &&
		answered?.ok &&
		openTasks.size &&
		!cancelled &&
		!lost &&
		!endCli &&
		child.exitCode === null
	) {
		const tasks = [...openTasks].map(([taskId, task]) => ({
			taskId,
			commandId: newClaudeCommandId(),
			...task,
		}));
		items = withClaudeBackground(items, turn.id, tasks);
		const parked = background.park({
			chatId: turn.session_id,
			child,
			marker: browserServer?.configFile ?? "",
			tasks,
		});
		parkedCli = parked;
		onLine = (line) => {
			parked.line(line);
			if (line.includes('"prompt_suggestion"')) take(line);
		};
	} else if (endCli || !answered?.ok) stop(child);
	/** Told once the turn is settled: only one that ended well leaves its CLI behind. */
	let settledWell: (well: boolean) => void = () => undefined;
	const sessionId = readSessionId(baseEnv, turn.session_id);
	const held = Boolean(
		keeps && kept && key && listed && browserServer && worktree && sessionId,
	);
	if (kept && key && listed && browserServer && worktree && sessionId && held) {
		kept.hold(
			{
				chatId: turn.session_id,
				process: running,
				server: browserServer,
				key,
				sessionId,
				cwd: workingDirectory,
				env: spawnEnv,
				memory: knownMemory,
				late: (line) => {
					if (line.includes('"prompt_suggestion"')) take(line);
				},
			},
			new Promise<boolean>((resolve) => {
				settledWell = resolve;
			}),
		);
		saveClaudeRecipe(recipeFile(baseEnv, turn.session_id), {
			sessionId,
			folder: folder ?? worktree.repository,
			repository: worktree.repository,
			cwd: workingDirectory,
			model: turn.model_id,
			args,
			prompt: toldPrompt,
			memory: memoryIndex,
			tools: listed,
			env: Object.fromEntries(
				Object.entries(spawnEnv).flatMap(([name, value]) =>
					value !== undefined && baseEnv[name] !== value ? [[name, value]] : [],
				),
			),
		});
	} else if (keeps) {
		closeBrowser();
		child.stdin?.end();
	}
	try {
		const settled = await settleTurn();
		if (settled !== "completed") parkedCli?.end();
		settledWell(settled === "completed");
		return settled;
	} catch (error) {
		parkedCli?.end();
		settledWell(false);
		throw error;
	}

	async function settleTurn(): Promise<
		"completed" | "failed" | "cancelled" | CutTurn
	> {
		if (lost) return "failed";
		// A turn that changed the app ends with its before/after pictures (and the last good version back if the page is broken).
		if (checks && seeing && (changedTheApp || editsModsFolder))
			await checks.beforeFinish(turn.id).catch(() => null);

		const answer = (result as { ok: boolean; text: string } | null) ?? null;
		if (cancelled) {
			const saved = await session.finalize("cancelled", items, messages);
			return saved === "completed" ? "completed" : "cancelled";
		}
		if (silent && !heardFromCli)
			return fail(
				`Claude Code did not answer within ${Math.round(startBound / 1000)} seconds, so it was stopped. Open \`claude\` in a terminal to check it is signed in, then send again.`,
			);
		if (code === null)
			return fail(
				"Claude Code is not installed on this computer. Install it (claude.com/claude-code), sign in with `claude`, then send again.",
			);
		// The plan is used up: another subscription here takes the turn over, in a
		// history that has what Claude did (its own session stays behind).
		const refusal =
			apiError && (!answer?.ok || answer.text.trim() === apiError)
				? apiError
				: answer?.ok
					? ""
					: (answer?.text ?? "");
		if (claudeCodeFailure(refusal).failure === "usage-limit") {
			if (
				await session.planSpent?.({
					items,
					messages: [...messages, ...steered],
				})
			)
				return "failed";
			return fail(refusal);
		}
		if (signedOut || (answer && isClaudeCodeSignedOut(answer.text)))
			return fail(CLAUDE_CODE_SIGNED_OUT_MESSAGE, "claude-code-sign-in");
		// It ended cleanly, without a word and without a Stop: an interrupt from outside.
		if (
			code === 0 &&
			heardFromCli &&
			!answer?.ok &&
			!answer?.text &&
			!apiError &&
			!session.wasStopped?.()
		) {
			debugStep("claude:interrupted", { again: Boolean(cut) });
			// (Cut off again: that it was picked up is no news any more.)
			items = cutItems(items, turn.id).filter(
				(item) => item.id !== `${turn.id}:picked-up`,
			);
			if (cut || !readSessionId(baseEnv, turn.session_id))
				return fail("Claude Code was interrupted.", "continue");
			// Its session is the next run's: the old process is gone first.
			await Promise.race([
				exited,
				new Promise((resolve) => setTimeout(resolve, 5_000).unref()),
			]);
			return {
				items: [
					...items,
					{
						kind: "notice",
						id: SessionItemId(`${turn.id}:picked-up`),
						message: "Claude Code was interrupted and picked up again.",
					},
				],
				messages: [...messages, ...steered],
				offset: offset + 1,
			};
		}
		if (!answer?.ok)
			return fail(
				apiError ||
					answer?.text ||
					running.stderr().trim().split("\n").at(-1) ||
					`Claude Code stopped (exit ${code}).`,
			);
		// Nothing was shown and nothing was said: that is not an answer.
		if (
			!answer.text.trim() &&
			!items
				.slice(history.items.length)
				.some(
					(item) =>
						item.kind !== "notice" &&
						item.kind !== "reasoning" &&
						item.kind !== "userMessage",
				)
		)
			return fail("Claude Code ended without an answer. Send again.");
		messages.push(...steered, { role: "assistant", content: answer.text });
		// The turn's work, committed on the chat's branch here, as for any local
		// turn. Y² has no worktree: it changes nothing.
		// A helper commits nothing: its work is its report's (a writer's patch).
		const tree = owner?.agentRole ? undefined : worktree;
		debugStep("claude:commit-start");
		const committed = tree
			? await localTurnCommit(
					baseEnv,
					portCommitAuthor(session),
					options.chatBranch,
				)(
					{
						machines: localWorkspaceMachines({ env: baseEnv }),
						vm: localWorkspaceId(tree.directory),
						cwd: tree.directory,
						branch: tree.branch,
						chatId: turn.session_id,
						...(tree.inPlace ? { inPlace: true as const } : {}),
						...(tree.gitSetupNotice
							? { gitSetupNotice: tree.gitSetupNotice }
							: {}),
					},
					(
						prompt.split("\n").find((line) => line.trim()) ?? "Claude Code"
					).slice(0, 72),
				).catch(() => undefined)
			: undefined;
		if (committed?.notice) {
			const changesItem = committedChangesItem(turn.id, committed.changes);
			items = [
				...items,
				{
					kind: "notice",
					id: SessionItemId(`${turn.id}:publication`),
					message: committed.notice,
				},
				...(changesItem ? [changesItem] : []),
			];
		}
		// A helper's report goes with finalize (a lead's own turn files none).
		debugStep("claude:finalize-start");
		if (!owner || !parkWaitingHelper(session, owner, items))
			await fileHelperReport(session, "completed", answer.text, writerReport());
		const saved = await session.finalize("completed", items, messages);
		debugStep("claude:finalize-end", { saved: String(saved) });
		if (
			suggest &&
			saved === "completed" &&
			nextSuggestionAllowed({ wanted: true, helper: false, items })
		) {
			const request = [...items]
				.reverse()
				.find((item) => item.kind === "userMessage" && !item.queued);
			// A CLI kept for its commands is not this one's to stop.
			const stayed = Boolean(parkedCli) || held;
			if (!stayed) suggesting.set(turn.session_id, child);
			const bound = setTimeout(() => {
				if (!stayed) stop(child);
			}, NEXT_SUGGESTION_BOUND_MS);
			bound.unref();
			void Promise.race([suggestionLine, exited]).then(() => {
				clearTimeout(bound);
				const own = stayed || suggesting.get(turn.session_id) === child;
				if (own && !stayed) suggesting.delete(turn.session_id);
				if (own && suggestion && request)
					session.tapSuggestion({
						chatId: turn.session_id,
						messageId: request.id,
						text: suggestion,
					});
			});
		}
		return saved ?? "failed";
	}
}
