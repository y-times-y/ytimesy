import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ModelMessage } from "ai";
import {
	ACP_DEFAULT_MODEL,
	type AcpAgent,
	acpAgent,
} from "#/domain/acp-agents";
import { AcpTurnMapper } from "#/domain/acp-stream";
import { localVisualQaInstructions } from "#/domain/agent-desktop";
import { applyPlanUpdate } from "#/domain/agent-todos";
import { applyApiProgress } from "#/domain/api-progress";
import { claudeCodePrompt } from "#/domain/claude-code-stream";
import { SessionItemId } from "#/domain/ids";
import type { LocalBrowserLink } from "#/domain/local-browser";
import { isSafeLocalModelId, parseLocalRevision } from "#/domain/local-route";
import { committedChangesItem, type SessionItem } from "#/domain/session-item";
import {
	ACP_TIMEOUTS,
	AcpAgentProcess,
	AcpError,
	type AcpMcpServer,
	type AcpModel,
	type AcpSessionInfo,
	type AcpTimeouts,
} from "./acp-client";
import { acpHostTools } from "./acp-host-tools";
import { decidePermission } from "./acp-permissions";
import {
	assertFolderAccess,
	ensureChatWorktree,
	FolderAccessBlocked,
	lastMessageConfirmsGitSetup,
	localTurnCommit,
	portCommitAuthor,
} from "./device-workspace";
import { localAgentEnv } from "./local-agent-env";
import {
	type LocalBrowserMcp,
	startLocalBrowserMcp,
} from "./local-browser-mcp";
import { localGitGuard } from "./local-git-guard";
import {
	localShell,
	localWorkspaceId,
	localWorkspaceMachines,
} from "./local-workspace-machines";
import type { TurnBoxTurnSession } from "./turn-box-client";

/**
 * A local chat on an ACP agent (docs/local-execution.md, "ACP agents"): the
 * user's own agent CLI (Antigravity's `agy acp`, Grok Build's
 * `grok agent stdio`) runs the whole turn in the chat's worktree, signed in
 * as they are. ytimesy is its ACP client: it streams the agent's updates into
 * the chat's items (acp-stream.ts), answers its permission requests with the
 * worktree rule (acp-permissions.ts), serves its file and terminal requests
 * inside the worktree (acp-host-tools.ts), and offers the built-in browser as
 * an MCP server. The agent runs its own loop and tools: it is never a model
 * behind ytimesy's harness. Credentials are the agent's own and are never
 * read here. The turn is committed on the chat's branch afterwards, as for
 * every local route, and shows no token counts (ACP has no per-turn usage).
 */

export type AcpOnComputer = {
	readonly allowed: (folder: string) => boolean;
	readonly allowDefaultPush?: (folder: string) => boolean;
	readonly env?: NodeJS.ProcessEnv;
	/** The agent's program (default: from the agent's table). */
	readonly bin?: string;
	readonly pollMs?: number;
	readonly browser?: LocalBrowserLink;
	readonly timeouts?: AcpTimeouts;
	/** The stdio bridge to the app's loopback MCP (default: the one shipped beside this file). */
	readonly bridge?: { readonly command: string; readonly args: string[] };
};

/** The program to start: the agent's override variable, else its name (found on PATH by the OS). */
export function acpBinary(agent: AcpAgent, env: NodeJS.ProcessEnv) {
	return env[agent.binEnv]?.trim() || agent.command;
}

/**
 * Where a program is on PATH (like `which`), or null. Nothing is run:
 * finding an agent must not start it.
 */
export function whichBinary(
	name: string,
	env: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform,
	isFile: (file: string) => boolean = (file) => {
		try {
			fs.accessSync(
				file,
				platform === "win32" ? fs.constants.F_OK : fs.constants.X_OK,
			);
			return fs.statSync(file).isFile();
		} catch {
			return false;
		}
	},
): string | null {
	if (/[\\/]/.test(name)) return isFile(name) ? name : null;
	const key =
		Object.keys(env).find((variable) => variable.toUpperCase() === "PATH") ??
		"PATH";
	const extensions =
		platform === "win32"
			? ["", ...(env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";")]
			: [""];
	const home = env.HOME ?? env.USERPROFILE ?? os.homedir();
	const folders = [
		...(env[key] ?? "").split(platform === "win32" ? ";" : ":"),
		// Where the installers put them, for an app started outside a shell.
		path.join(home, ".local", "bin"),
		path.join(home, ".grok", "bin"),
		"/opt/homebrew/bin",
		"/usr/local/bin",
	].filter(Boolean);
	for (const folder of folders)
		for (const extension of extensions) {
			const file = path.join(folder, name + extension);
			if (isFile(file)) return file;
		}
	return null;
}

/** Whether this computer has the agent (its program), without starting it; the path when so. */
export function acpAgentFound(
	agent: AcpAgent,
	env: NodeJS.ProcessEnv = process.env,
): string | null {
	return whichBinary(acpBinary(agent, env), env);
}

function sessionFile(env: NodeJS.ProcessEnv, agent: AcpAgent, chatId: string) {
	return path.join(
		env.YTIMESY_STATE_DIR ?? path.join(env.HOME ?? os.homedir(), ".ytimesy"),
		"acp-sessions",
		`${agent.provider}-${chatId.replace(/[^0-9a-f-]/gi, "")}.json`,
	);
}

const SESSION_ID = /^[A-Za-z0-9_.:-]{1,200}$/;

function readSessionId(
	env: NodeJS.ProcessEnv,
	agent: AcpAgent,
	chatId: string,
) {
	try {
		const value = JSON.parse(
			fs.readFileSync(sessionFile(env, agent, chatId), "utf8"),
		) as { sessionId?: unknown };
		return typeof value.sessionId === "string" &&
			SESSION_ID.test(value.sessionId)
			? value.sessionId
			: null;
	} catch {
		return null;
	}
}

function saveSessionId(
	env: NodeJS.ProcessEnv,
	agent: AcpAgent,
	chatId: string,
	id: string,
) {
	const file = sessionFile(env, agent, chatId);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, JSON.stringify({ sessionId: id }), { mode: 0o600 });
}

/** The stdio program that pipes an agent's MCP to the app's loopback endpoint. */
function defaultBridge() {
	let here: string | null = null;
	try {
		here =
			typeof __dirname === "string"
				? __dirname
				: path.dirname(fileURLToPath(import.meta.url));
	} catch {
		// A bundle without import.meta.url, and no __dirname: no bridge.
	}
	if (!here) return null;
	const script = [
		path.join(here, "acp-mcp-bridge.mjs"),
		path.join(here, "..", "acp-mcp-bridge.mjs"),
	].find((candidate) => fs.existsSync(candidate));
	return script ? { command: process.execPath, args: [script] } : null;
}

/** What went wrong in the person's words, one short line. */
function failureLine(agent: AcpAgent, error: unknown): string {
	if (error instanceof AcpError) {
		const detail = error.stderr.trim().split("\n").at(-1)?.slice(0, 200);
		switch (error.failure) {
			case "auth":
				return agent.signInHint;
			case "unavailable":
				return `${agent.name} is not installed on this computer. Install it (${agent.installUrl}), sign in, then send again.`;
			case "timeout":
				return `${agent.name} stopped answering.${detail ? ` ${detail}` : ""}`;
			case "exited":
				return `${agent.name} stopped unexpectedly.${detail ? ` ${detail}` : ""}`;
			default:
				return `${agent.name} could not run this turn: ${error.message}`;
		}
	}
	return `${agent.name} could not run this turn.`;
}

/**
 * initialize, then the session: resumed when the agent can and this chat has
 * one, else new. A sign-in the agent asks for is answered only by a method of
 * its table that reuses its own cached login; otherwise `AcpError("auth")`.
 */
async function openSession(
	agent: AcpAgent,
	process: AcpAgentProcess,
	input: {
		readonly cwd: string;
		readonly mcpServers: readonly AcpMcpServer[];
		readonly previous: string | null;
		readonly suppress: (on: boolean) => void;
	},
): Promise<{ session: AcpSessionInfo; resumed: boolean }> {
	const info = await process.initialize();
	const start = async () => {
		if (input.previous && (info.resumeSession || info.loadSession)) {
			try {
				const method = info.resumeSession ? "session/resume" : "session/load";
				// Loading replays the history as updates: not this turn's.
				input.suppress(method === "session/load");
				const session = await process.resumeSession({
					sessionId: input.previous,
					cwd: input.cwd,
					method,
					mcpServers: input.mcpServers,
				});
				return { session, resumed: true };
			} catch (error) {
				if (error instanceof AcpError && error.failure === "auth") throw error;
				if (error instanceof AcpError && error.failure === "exited")
					throw error;
				// A session the agent no longer has: a new one, with the history.
			} finally {
				input.suppress(false);
			}
		}
		return {
			session: await process.newSession({
				cwd: input.cwd,
				mcpServers: input.mcpServers,
			}),
			resumed: false,
		};
	};
	try {
		return await start();
	} catch (error) {
		if (!(error instanceof AcpError) || error.failure !== "auth") throw error;
		const method = info.authMethods.find(
			(candidate) =>
				candidate.type !== "terminal" &&
				agent.silentAuth.includes(candidate.id),
		);
		if (!method) throw error;
		try {
			await process.authenticate(method.id);
		} catch {
			throw new AcpError("auth", "The agent is not signed in.");
		}
		return await start();
	}
}

/** The model to select, or an error line when the agent does not offer it. */
function modelChoice(
	model: string,
	session: AcpSessionInfo,
): { set: string | null } | { error: string } {
	if (model === ACP_DEFAULT_MODEL || !session.modelConfigId)
		return { set: null };
	if (model === session.currentModel) return { set: null };
	if (
		session.models.length > 0 &&
		!session.models.some((candidate) => candidate.id === model)
	)
		return { error: `The agent does not offer the model ${model}.` };
	return { set: model };
}

/**
 * Runs one turn of a local chat on an ACP agent, start to finalize. Returns
 * how the turn settled.
 */
export async function runAcpOnComputer(
	session: TurnBoxTurnSession,
	options: AcpOnComputer,
): Promise<"completed" | "failed" | "cancelled"> {
	const turn = session.turn;
	const baseEnv = { ...(options.env ?? process.env) };
	const history = await session.history();
	let items = [...(history.items as SessionItem[])];
	const messages = [...(history.messages as ModelMessage[])];
	const fail = async (message: string) => {
		items = [
			...items,
			{ kind: "error", id: SessionItemId(`${turn.id}:error`), message },
		];
		const saved = await session.finalize("failed", items, messages);
		return saved === "cancelled" ? "cancelled" : ("failed" as const);
	};
	const provider = parseLocalRevision(turn.connection_revision)?.provider;
	const agent = provider ? acpAgent(provider) : null;
	if (!agent) return fail("This chat's agent is not one this app can run.");
	if (!isSafeLocalModelId(turn.model_id))
		return fail(`That model name is not one ${agent.name} can be used with.`);

	const { folder } = (await session.port("devicePlacement", {})) as {
		folder: string | null;
	};
	if (!folder || !options.allowed(folder))
		return fail(
			"This computer did not pick this chat's folder. Add it in Settings › This computer, then send again.",
		);
	try {
		await assertFolderAccess(folder);
	} catch (error) {
		if (error instanceof FolderAccessBlocked) return fail(error.message);
		throw error;
	}
	const worktree = await ensureChatWorktree(folder, turn.session_id, baseEnv, {
		allowed: options.allowed,
		confirmed: await lastMessageConfirmsGitSetup({
			history: async () => ({ messages }),
		}),
		commitAuthor: portCommitAuthor(session),
	});
	const home = baseEnv.HOME ?? baseEnv.USERPROFILE ?? os.homedir();
	// The agent's own environment: an allow-list (never the app's keys), with
	// the git guard that holds a push to the default branch.
	const guard = {
		...(await localGitGuard(path.join(home, ".ytimesy", "git-hooks"), baseEnv)),
		YTIMESY_ALLOW_DEFAULT_PUSH: options.allowDefaultPush?.(folder) ? "1" : "0",
	};
	const env = { ...localAgentEnv(baseEnv), ...guard };

	const previous = readSessionId(baseEnv, agent, turn.session_id);
	let prompt = claudeCodePrompt(
		messages as readonly { role: string; content: unknown }[],
		Boolean(previous),
	);
	if (!prompt.trim()) return fail(`There was no message for ${agent.name}.`);
	const title = (
		prompt.split("\n").find((line) => line.trim()) ?? agent.name
	).slice(0, 72);

	// The built-in browser, as an MCP server the agent starts through our stdio bridge.
	const browserTurn = options.browser?.turn(turn.session_id, turn.id);
	let browserServer: LocalBrowserMcp | undefined;
	const mcpServers: AcpMcpServer[] = [];
	if (browserTurn) {
		const bridge = options.bridge ?? defaultBridge();
		try {
			if (!bridge) throw new Error("No MCP bridge.");
			browserServer = await startLocalBrowserMcp({ browser: browserTurn });
			mcpServers.push({
				name: "ytimesy",
				command: bridge.command,
				args: bridge.args,
				env: [
					{ name: "YTIMESY_MCP_URL", value: browserServer.url },
					{ name: "YTIMESY_MCP_TOKEN", value: browserServer.token },
					{ name: "ELECTRON_RUN_AS_NODE", value: "1" },
				],
			});
			prompt = `${localVisualQaInstructions((name) => name)} The browser tools come from the "ytimesy" MCP server.\n\n${prompt}`;
		} catch {
			// No browser this turn; the turn itself is unaffected.
			browserTurn.end();
			browserServer = undefined;
		}
	}
	const closeBrowser = () => {
		browserTurn?.end();
		void browserServer?.close();
	};

	const mapper = new AcpTurnMapper({ prefix: `acp-${turn.id.slice(0, 8)}` });
	let dirty = false;
	let suppressed = false;
	let answer = "";
	const effectsOf = (update: unknown) => {
		if (suppressed) return;
		for (const effect of mapper.update(update)) apply(effect);
	};
	const apply = (effect: ReturnType<AcpTurnMapper["update"]>[number]) => {
		if (effect.kind === "plan") {
			items = applyPlanUpdate(items, turn.id, { plan: effect.plan });
		} else {
			if (effect.event.type === "text-delta") answer += effect.event.text;
			items = applyApiProgress(items, turn.id, effect.event);
		}
		dirty = true;
	};
	const notice = (message: string, key: string) => {
		items = [
			...items,
			{ kind: "notice", id: SessionItemId(`${turn.id}:${key}`), message },
		];
		dirty = true;
	};
	let refusals = 0;

	const host = acpHostTools({
		worktree: worktree.directory,
		shell: localShell(process.platform, baseEnv),
		env: baseEnv,
		extraEnv: guard,
	});
	let agentProcess: AcpAgentProcess;
	try {
		agentProcess = AcpAgentProcess.start(
			{
				command: options.bin ?? acpBinary(agent, baseEnv),
				args: agent.args,
				cwd: worktree.directory,
				env,
			},
			{
				onUpdate: (_sessionId, update) => effectsOf(update),
				permission: (request) => {
					const decision = decidePermission(worktree.directory, request);
					if (!decision.allow)
						notice(decision.reason ?? "Refused.", `refused-${++refusals}`);
					return decision.outcome;
				},
				readTextFile: host.readTextFile,
				writeTextFile: host.writeTextFile,
				...(host.terminal ? { terminal: host.terminal } : {}),
			},
			options.timeouts ?? ACP_TIMEOUTS,
		);
	} catch (error) {
		closeBrowser();
		host.dispose();
		return fail(failureLine(agent, error));
	}

	let cancelled = false;
	let lost = false;
	let sessionId: string | null = null;
	let cancelSent = false;
	const watch = setInterval(() => {
		if (dirty) {
			dirty = false;
			session.publishProgress(items);
		}
		void session.renew().then(
			(state) => {
				if (state === "cancel") cancelled = true;
				if (state === "lost") lost = true;
				if (lost) agentProcess.kill();
				else if (cancelled && sessionId && !cancelSent) {
					cancelSent = true;
					agentProcess.cancel(sessionId);
				}
			},
			() => undefined,
		);
	}, options.pollMs ?? 1_000);

	let failure: string | null = null;
	let stopReason = "end_turn";
	let resumed = false;
	try {
		const opened = await openSession(agent, agentProcess, {
			cwd: worktree.directory,
			mcpServers,
			previous,
			suppress: (on) => {
				suppressed = on;
			},
		});
		resumed = opened.resumed;
		sessionId = opened.session.sessionId;
		saveSessionId(baseEnv, agent, turn.session_id, sessionId);
		const choice = modelChoice(turn.model_id, opened.session);
		if ("error" in choice) failure = choice.error;
		else if (choice.set && opened.session.modelConfigId)
			await agentProcess.setConfigOption(
				sessionId,
				opened.session.modelConfigId,
				choice.set,
			);
		if (!failure) {
			// A Stop that came while the session opened is answered now.
			if (cancelled && !cancelSent) {
				cancelSent = true;
				agentProcess.cancel(sessionId);
			}
			// A session that could not be resumed starts from the chat's history.
			if (previous && !resumed)
				prompt = claudeCodePrompt(
					messages as readonly { role: string; content: unknown }[],
					false,
				);
			stopReason = await agentProcess.prompt(sessionId, prompt);
		}
	} catch (error) {
		failure = failureLine(agent, error);
		if (error instanceof AcpError && error.failure === "timeout")
			agentProcess.kill();
	} finally {
		clearInterval(watch);
		for (const effect of mapper.finish()) apply(effect);
		host.dispose();
		agentProcess.close();
		closeBrowser();
	}
	items = applyApiProgress(items, turn.id, {
		type: "finish",
		// No token counts: ACP has no per-turn usage, and zero would be false.
		inputTokens: null,
		outputTokens: null,
		reason: cancelled || lost || failure ? "error" : "stop",
	});
	if (lost) return "failed";
	if (cancelled || stopReason === "cancelled") {
		const saved = await session.finalize("cancelled", items, messages);
		return saved === "completed" ? "completed" : "cancelled";
	}
	if (failure) return fail(failure);
	if (stopReason === "refusal")
		return fail(`${agent.name} declined this request.`);
	if (stopReason === "max_tokens" || stopReason === "max_turn_requests")
		notice(
			`${agent.name} stopped early (${stopReason.replaceAll("_", " ")}).`,
			"limit",
		);
	if (answer.trim()) messages.push({ role: "assistant", content: answer });
	// The turn's work, committed on the chat's branch here, as for any local turn.
	const committed = await localTurnCommit(baseEnv, portCommitAuthor(session))(
		{
			machines: localWorkspaceMachines({ env: baseEnv }),
			vm: localWorkspaceId(worktree.directory),
			cwd: worktree.directory,
			...(worktree.gitSetupNotice
				? { gitSetupNotice: worktree.gitSetupNotice }
				: {}),
		},
		title,
	).catch(() => undefined);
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
	const saved = await session.finalize("completed", items, messages);
	return saved ?? "failed";
}

/** What a look at an agent found: its models and whether it is signed in. */
export type AcpProbe = {
	readonly signedIn: boolean;
	readonly models: readonly AcpModel[];
	readonly error?: string;
};

/**
 * Asks an agent for its models: start it in an empty temporary folder,
 * initialize, open a session (nothing is prompted), read the model choices and
 * stop it. Never authenticates by anything but the agent's own cached login,
 * and never reads a credential.
 */
export async function probeAcpAgent(
	agent: AcpAgent,
	options: {
		readonly env?: NodeJS.ProcessEnv;
		readonly bin?: string;
		readonly timeouts?: AcpTimeouts;
	} = {},
): Promise<AcpProbe> {
	const baseEnv = options.env ?? process.env;
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-acp-probe-"));
	const noop = async () => {
		throw new Error("Not available while looking at the agent.");
	};
	let process_: AcpAgentProcess | undefined;
	try {
		process_ = AcpAgentProcess.start(
			{
				command: options.bin ?? acpBinary(agent, baseEnv),
				args: agent.args,
				cwd: folder,
				env: localAgentEnv(baseEnv),
			},
			{
				onUpdate: () => undefined,
				permission: () => ({ outcome: "cancelled" }),
				readTextFile: noop,
				writeTextFile: noop,
			},
			options.timeouts ?? ACP_TIMEOUTS,
		);
		const { session } = await openSession(agent, process_, {
			cwd: folder,
			mcpServers: [],
			previous: null,
			suppress: () => undefined,
		});
		return { signedIn: true, models: session.models };
	} catch (error) {
		if (error instanceof AcpError && error.failure === "auth")
			return { signedIn: false, models: [] };
		return {
			signedIn: false,
			models: [],
			error: failureLine(agent, error),
		};
	} finally {
		process_?.close();
		fs.rmSync(folder, { recursive: true, force: true });
	}
}
