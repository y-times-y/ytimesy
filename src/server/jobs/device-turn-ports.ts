import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { jsonSchema, type ToolSet, tool } from "ai";
import { latestCanvasRevision } from "#/domain/canvas";
import {
	isLocalSignInProvider,
	type LocalProvider,
	localConnection,
	parseLocalConnectionId,
	parseLocalRevision,
} from "#/domain/local-route";
import type { PublicModelConnection } from "#/domain/model-connection";
import { LOOK_SCREENS, LOOK_TOOL } from "#/domain/mods-self-check";
import type { FileChangeEntry, SessionItem } from "#/domain/session-item";
import { managedAuth } from "../auth/codex-managed-auth";
import type { AgentToolWorkspace } from "../services/agent-tool-workspace";
import { materializeMessageAttachments } from "../services/message-attachments";
import { deviceCodexAccess } from "./device-codex";
import { deviceMemoryPort, deviceNoSubagentMemory } from "./device-memory";
import {
	deviceMoveToCloud,
	type MoveHistorySource,
	type MoveSummary,
} from "./device-move-to-cloud";
import { deviceSubagentToolDeps } from "./device-subagent-deps";
import type { ChatBranchRecord } from "./device-workspace";
import { deviceXaiFetch, parseXaiLogin } from "./device-xai";
import { REFUSED_PUSH_FILE } from "./local-git-guard";
import type { TurnBoxTurnSession } from "./turn-box-client";
import { type BoxTurnPorts, boxTurnPorts } from "./turn-box-ports";
import type { TurnPorts } from "./turn-ports";

/**
 * The turn ports of a local chat's turn on the user's computer
 * (docs/local-execution.md). They are a box's ports (turn-box-ports.ts: the
 * edge's lease-checked API for history, progress and the chat's data) with
 * what touches a machine or a model done here instead:
 *
 * - the model: the provider's own API with the user's key from this computer
 *   (never through ytimesy);
 * - the workspace: the chat's git worktree (device-workspace.ts);
 * - the turn's commit: in that worktree, on the chat's branch, not pushed;
 * - secrets: the user's own environment; no file is written for them;
 * - helper chats (subagents) run on this computer too, a writer in its own
 *   worktree forked from its lead's; the edge opens and starts them (the
 *   database stays there). The fusion lead and Y are off.
 */

/**
 * What of the harness a device turn does not run: the fusion lead and Y.
 * Helpers follow the user's setting, on the lead's own model and key (role
 * models name cloud routes this computer has no key for).
 */
export const DEVICE_VARIANT = {
	lead: "off",
	y: "off",
	roleModels: {},
} as const;

/**
 * Tools a device turn does not offer: the cloud machine's environment setup
 * (a computer has its own). It stays in cloud chats; moving the chat there
 * brings it. Helpers, the canvas, project secrets and push approval work here.
 */
export const DEVICE_HIDDEN_TOOLS: readonly string[] = [
	"save_project_environment",
];

/**
 * A local chat's project secrets for one turn, in memory only (docs/
 * local-execution.md): loaded from the edge with the turn's grant, handed to
 * commands as variables once the turn may have them, gone with the turn.
 */
export function deviceSecretMemory() {
	let loaded: Record<string, string> = {};
	let active: Record<string, string> = {};
	/** Not secrets: settings the agent's commands read (the git guard's). */
	const variables: Record<string, string> = {};
	return {
		set(name: string, value: string) {
			variables[name] = value;
		},
		load(values: Record<string, string>) {
			loaded = values;
		},
		/** The harness writes secrets for this turn (a reader never does). */
		activate() {
			active = loaded;
		},
		commandEnv: () => ({ ...variables, ...active }),
	};
}
export type DeviceSecretMemory = ReturnType<typeof deviceSecretMemory>;

/** The push the local git guard refused in this worktree, once (it is taken). */
async function takeRefusedPush(cwd: string | undefined) {
	if (!cwd) return null;
	const gitDir = await new Promise<string>((resolve) =>
		execFile(
			"git",
			["rev-parse", "--absolute-git-dir"],
			{ cwd, timeout: 30_000, killSignal: "SIGKILL" },
			(error, out) => resolve(error ? "" : out.trim()),
		),
	);
	if (!gitDir) return null;
	const file = path.join(gitDir, REFUSED_PUSH_FILE);
	const raw = await fs.promises.readFile(file, "utf8").catch(() => null);
	if (!raw) return null;
	await fs.promises.rm(file, { force: true });
	try {
		const value = JSON.parse(raw) as Record<string, unknown>;
		const text = (key: string) =>
			typeof value[key] === "string" ? (value[key] as string) : "";
		const record = {
			owner: text("owner"),
			name: text("name"),
			branch: text("branch"),
			oldId: text("oldId"),
			newId: text("newId"),
		};
		return record.owner && record.name && record.branch ? record : null;
	} catch {
		return null;
	}
}

/** The user's model logins on this computer (the desktop's keychain). */
export type DeviceModelLogins = {
	/** A provider's key, or a plan's sign-in (its login, as JSON). */
	apiKey(provider: LocalProvider): Promise<string | null>;
	/** Keeps a plan's refreshed login (the keychain). */
	saveLogin?(provider: LocalProvider, login: string): Promise<void>;
};

export class LocalLoginMissing extends Error {
	constructor(readonly provider: LocalProvider) {
		super(
			isLocalSignInProvider(provider)
				? "This computer is not signed in to your ChatGPT plan. Sign in in the desktop app (Settings › This computer), then send again."
				: `No ${localConnection(provider).label.replace(" on this computer", "")} key on this computer. Add it in the desktop app (Settings › This computer), then send again.`,
		);
		this.name = "LocalLoginMissing";
	}
}

/**
 * The highest revision of a canvas title this computer holds for the turn's
 * chat (0 when new), read from the local store's items.
 */
export function savedLocalCanvasRevision(
	history: MoveHistorySource,
	session: Pick<TurnBoxTurnSession, "turn">,
): (title: string) => Promise<number> {
	return async (title) => {
		try {
			return latestCanvasRevision(
				history
					.items(session.turn.session_id)
					.map((entry) => entry.item as SessionItem),
				title,
			);
		} catch {
			// A store that cannot answer numbers from the turn's own items.
			return 0;
		}
	};
}

/** What a turn's local commit reports (shown in the chat). */
export type LocalCommit = (
	workspace: AgentToolWorkspace,
	message: string,
) => Promise<
	{ notice?: string; changes?: readonly FileChangeEntry[] } | undefined
>;

/**
 * The desktop app's Customize chat (a local chat in the app's own mods
 * folder): the `look` tool, and the self-check around its turns. The app
 * answers each call (its page is where the checks run).
 */
export type DeviceCustomize = {
	/** Whether this folder is the app's mods folder. */
	readonly owns: (folder: string) => boolean;
	readonly start: (turnId: string) => Promise<void>;
	readonly afterTool: (turnId: string, tool: string) => Promise<string | null>;
	readonly beforeFinish: (turnId: string) => Promise<string | null>;
	readonly look: (screens: readonly string[]) => Promise<{
		readonly text: string;
		readonly images: readonly {
			readonly label: string;
			readonly base64: string;
		}[];
	}>;
};

/** The Customize chat's `look`: pictures for the model, as images it sees. */
function lookTool(customize: DeviceCustomize) {
	return tool({
		description: LOOK_TOOL.description,
		inputSchema: jsonSchema<{ screens?: string[] }>(
			LOOK_TOOL.inputSchema as unknown as Parameters<typeof jsonSchema>[0],
		),
		execute: async (args: { screens?: string[] }) =>
			customize.look(
				(args.screens ?? []).filter((screen) =>
					(LOOK_SCREENS as readonly string[]).includes(screen),
				),
			),
		toModelOutput: ({ output }) => ({
			type: "content",
			value: [
				{ type: "text", text: output.text },
				...output.images.flatMap((image) => [
					{ type: "text" as const, text: image.label },
					{
						type: "file" as const,
						data: { type: "data" as const, data: image.base64 },
						mediaType: "image/jpeg",
					},
				]),
			],
		}),
	});
}

/** A tool this computer adds to its own chats: run here, given the turn's working folder. */
export type DeviceExtraTool = {
	readonly name: string;
	readonly description: string;
	readonly inputSchema: Record<string, unknown>;
	call(
		input: unknown,
		context: { readonly cwd: string | null },
	): Promise<string>;
};

export async function deviceTurnPorts(
	session: TurnBoxTurnSession,
	input: {
		readonly logins: DeviceModelLogins;
		readonly workspace: TurnPorts["deferredApiTurnWorkspace"];
		readonly commit: LocalCommit;
		readonly fetch?: typeof fetch;
		/** Another base URL for a provider (a local proxy the user runs; tests). */
		readonly modelBaseUrl?: Partial<Record<LocalProvider, string>>;
		/** This turn's project secrets, in memory (deviceSecretMemory). */
		readonly secrets?: DeviceSecretMemory;
		/** This computer's environment (where the helper-fork registry is). */
		readonly env?: NodeJS.ProcessEnv;
		/** The local store's history, for move_to_cloud (absent: the server already holds it). */
		readonly history?: MoveHistorySource;
		/** The native "move this chat?" question (desktop app only); absent: no move. */
		readonly confirmMove?: (summary: MoveSummary) => Promise<boolean>;
		/** Where this computer remembers each chat's branch (the local store). */
		readonly chatBranch?: ChatBranchRecord;
		/** The app's memory folder: chats here read and write their memory there (device-memory.ts). */
		readonly memoryDir?: string;
		/** Tools this computer adds to its own chats (the desktop app's allowed full-access plugins). */
		readonly extraTools?: () => Promise<readonly DeviceExtraTool[]>;
		/** The desktop app's Customize chat: its look tool and self-check (DeviceCustomize). */
		readonly customize?: DeviceCustomize;
	},
): Promise<BoxTurnPorts> {
	const box = boxTurnPorts(session);
	const route = parseLocalRevision(session.turn.connection_revision);
	if (!route)
		throw new Error("This turn is not a local chat's: it cannot run here.");
	const apiKey = await input.logins.apiKey(route.provider);
	if (!apiKey) throw new LocalLoginMissing(route.provider);
	const connection = (id: string): PublicModelConnection | null => {
		const provider = parseLocalConnectionId(id);
		if (provider !== route.provider) return null;
		const base = localConnection(provider, { includeRetired: true });
		const override = input.modelBaseUrl?.[provider];
		return override ? { ...base, baseUrl: override } : base;
	};
	/** The workspace this turn prepared (its commit happens there). */
	let prepared: AgentToolWorkspace | undefined;
	const workspace: TurnPorts["deferredApiTurnWorkspace"] = (...args) => {
		const deferred = input.workspace(...args);
		const remember = (ready: AgentToolWorkspace) => {
			prepared = ready;
			return ready;
		};
		return Object.assign(() => deferred().then(remember), {
			checkedOut: () => deferred.checkedOut().then(remember),
			pinnedBase: deferred.pinnedBase,
			plannedDirectory: deferred.plannedDirectory,
			pinnedBaseFile: deferred.pinnedBaseFile,
		}) as ReturnType<TurnPorts["deferredApiTurnWorkspace"]>;
	};
	// The ChatGPT plan: ChatGPT's Codex backend with this computer's login,
	// as a turn runner box reaches it through the edge (device-codex.ts).
	const codexAccess =
		route.provider === "codex"
			? deviceCodexAccess({
					login: managedAuth(JSON.parse(apiKey)),
					save: async (login) =>
						input.logins.saveLogin?.("codex", JSON.stringify(login)),
					userId: session.turn.user_id,
					...(input.fetch ? { fetch: input.fetch } : {}),
				})
			: null;
	// Grok with the user's xAI sign-in (the Grok CLI's login, device-xai.ts):
	// the key's value is the login, and requests carry its refreshed token.
	const xaiLogin = route.provider === "xai" ? parseXaiLogin(apiKey) : null;
	const xaiFetch = xaiLogin
		? deviceXaiFetch({
				login: xaiLogin,
				save: async (login) => input.logins.saveLogin?.("xai", login),
				...(input.fetch ? { transport: input.fetch } : {}),
			})
		: null;
	const extraTools = input.extraTools;
	const customize = input.customize;
	const turnId = session.turn.id;
	/** Whether this turn is the Customize chat's (its folder is the app's mods folder). */
	let customizeTurn: Promise<boolean> | undefined;
	const isCustomize = () => {
		if (!customize) return Promise.resolve(false);
		customizeTurn ??= (async () => {
			if (prepared) return customize.owns(prepared.cwd);
			const placement = (await session
				.port("devicePlacement", {})
				.catch(() => null)) as { folder?: string | null } | null;
			return Boolean(placement?.folder && customize.owns(placement.folder));
		})().catch(() => false);
		return customizeTurn;
	};
	const ports: TurnPorts = {
		...box,
		// This computer's own tools join the turn's MCP listing: offered to the
		// model like any MCP tool, run here (never on the edge), each call given
		// the turn's working folder.
		...(extraTools || customize
			? {
					mcpTools: async (signal: AbortSignal) => {
						const base = box.mcpTools
							? await box.mcpTools(signal)
							: {
									tools: {},
									catalog: [],
									purposes: {},
									unavailable: [],
									close: async () => undefined,
								};
						const extra = extraTools ? await extraTools().catch(() => []) : [];
						const customizing = await isCustomize();
						if (!extra.length && !customizing) return base;
						const tools: ToolSet = { ...base.tools };
						for (const entry of extra)
							tools[entry.name] = tool({
								description: `[Plugin] ${entry.description || entry.name}`,
								inputSchema: jsonSchema(
									entry.inputSchema as Parameters<typeof jsonSchema>[0],
								),
								execute: (toolInput: unknown) =>
									entry.call(toolInput, { cwd: prepared?.cwd ?? null }),
							});
						if (customizing && customize) {
							// The picture before the turn changes anything.
							await customize.start(turnId).catch(() => undefined);
							tools[LOOK_TOOL.name] = lookTool(customize);
						}
						return { ...base, tools };
					},
				}
			: {}),
		...(customize
			? {
					turnGuard: {
						active: isCustomize,
						afterTool: async (name: string) =>
							(await isCustomize()) ? customize.afterTool(turnId, name) : null,
						beforeFinish: async () =>
							(await isCustomize()) ? customize.beforeFinish(turnId) : null,
					},
				}
			: {}),
		modelAccess: codexAccess ?? {
			loadConnection: async (_userId, connectionId) => connection(connectionId),
			// The provider's own API: the SDK appends its paths to this.
			baseUrl:
				input.modelBaseUrl?.[route.provider] ??
				localConnection(route.provider).baseUrl,
			apiKey: xaiLogin?.accessToken ?? apiKey,
			fetch: xaiFetch ?? input.fetch ?? globalThis.fetch,
		},
		...(codexAccess
			? {
					// The plan's login is this computer's, checked above.
					hasManagedCodexAuth: (async () =>
						true) as unknown as TurnPorts["hasManagedCodexAuth"],
					warmCodexSubscriptionCatalog: (() =>
						undefined) as unknown as TurnPorts["warmCodexSubscriptionCatalog"],
				}
			: {}),
		loadModelConnection: (async (_userId: string, id: string) =>
			connection(id)) as unknown as TurnPorts["loadModelConnection"],
		variantOverride: DEVICE_VARIANT,
		// The canvas tool numbers a revision from what this chat holds: the
		// server keeps no canvas of a chat whose content stays here, so the
		// number comes from this computer's own copy (without that, every turn
		// restarted a canvas at revision 1).
		...(input.history
			? {
					savedCanvasRevision: savedLocalCanvasRevision(input.history, session),
				}
			: {}),
		// The user can ask the agent to move this chat to the cloud.
		moveToCloud: deviceMoveToCloud({
			session,
			// A chat that stays on this computer has no server record: the move
			// CREATES the cloud chat (docs/design/local-only-chats.md, 4.6). With no
			// server step to do it, the tool says so in one line.
			...(session.isStandalone && !session.canMoveToCloud
				? {
						unavailable:
							"Move to cloud is not available for chats that stay on this computer yet.",
					}
				: {}),
			...(session.canMoveToCloud ? { createsChat: true } : {}),
			...(input.history ? { history: input.history } : {}),
			...(input.confirmMove ? { confirm: input.confirmMove } : {}),
			...(input.env ? { env: input.env } : {}),
			...(input.chatBranch ? { chatBranch: input.chatBranch } : {}),
		}),
		// Memory is this computer's own files, never the edge's (device-memory.ts).
		...(input.memoryDir
			? {
					turnMemory: deviceMemoryPort({
						memoryDir: input.memoryDir,
						folder: async () =>
							(
								(await session.port("devicePlacement", {})) as {
									folder: string | null;
								}
							).folder,
						...(input.env ? { env: input.env } : {}),
					}),
					subagentMemory: deviceNoSubagentMemory,
				}
			: {}),
		// Y² placed on this computer: what it starts and messages stays here.
		ySquaredComputer: true,
		hiddenTools: DEVICE_HIDDEN_TOOLS,
		contentStaysHere: () => session.contentStaysHereNow(),
		localHelpers: () => session.hasLocalHelpers(),
		// One chat per worktree: nothing else runs in it.
		otherRunningTurnOnMachine: async () => false,
		// What a box does through the edge and a computer does itself, or not
		// at all: the user's own git (never the proxy's setup), the tools that
		// save secrets and ask for pushes (this computer's ports below), Claude
		// Code (device-claude-code.ts), and no failover or account rotation to
		// the cloud's connections (the turn stays on this computer's login).
		machineGit: () => null,
		remoteTool: undefined,
		claudeBox: undefined,
		// A computer has no database to measure.
		writePressure: { factor: () => 1, sampleIfDue: async () => undefined },
		planFailover: undefined,
		subscriptionAccounts: undefined,
		// A helper's report goes with finalize: the edge files it after.
		reportBeforeFinalize: true,
		// A writer's work reaches the chat's own worktree, then its branch.
		integrateHelperPatches: true,
		saveAgentTaskResultAndEvent: async (task) => {
			const summary = task.summary.trim();
			if (summary)
				session.reportAtFinalize = {
					summary: summary.slice(0, 200_000),
					eventType: task.eventType,
				};
			return null;
		},
		subagentToolDeps: deviceSubagentToolDeps({
			session,
			base: box.subagentToolDeps,
			...(input.env ? { env: input.env } : {}),
			vm: () => prepared?.vm,
		}),
		// Values from the edge, for this chat's project, kept in memory and
		// given to the commands; nothing is written to this computer's disk.
		loadAgentProjectSecrets: async () => {
			const answer = (await session.port("deviceProjectSecrets", {})) as {
				secrets: readonly { name: string; kind: string; value: string }[];
				names: Awaited<
					ReturnType<TurnPorts["loadAgentProjectSecrets"]>
				>["names"];
			};
			input.secrets?.load(
				Object.fromEntries(answer.secrets.map((s) => [s.name, s.value])),
			);
			return {
				envFile: "",
				redact: answer.secrets
					.filter((s) => s.kind === "runtime")
					.map((s) => s.value),
				names: answer.names,
			};
		},
		writeAgentProjectSecrets: async () => {
			input.secrets?.activate();
		},
		// The app wrote the attached files on this computer when the message was
		// sent (local-send.ts); the edge refuses to write them for a computer's
		// turn, so the check stays here, as before turn boxes asked the edge.
		materializeMessageAttachments,
		// request_push_approval: the local git guard's refused push becomes
		// the same row the cloud's proxy records, through the edge.
		gitPushRequests: {
			...box.gitPushRequests,
			latestRefused: async (wanted) => {
				const record = await takeRefusedPush(prepared?.cwd);
				if (
					!record ||
					record.branch !== wanted.branch ||
					record.owner.toLowerCase() !== wanted.owner.toLowerCase() ||
					record.name.toLowerCase() !== wanted.name.toLowerCase()
				)
					return null;
				return (await session.port("deviceRefusedPush", record)) as Awaited<
					ReturnType<TurnPorts["gitPushRequests"]["latestRefused"]>
				>;
			},
			markRequested: async (_userId, requestId) =>
				(await session.port("deviceMarkPushRequested", {
					requestId,
				})) as boolean,
		} as TurnPorts["gitPushRequests"],
		// save_project_secret: the edge saves it to this chat's own project.
		saveVisibleProjectSecret: (async (secret: {
			name: string;
			value: string;
			kind: unknown;
		}) =>
			session.port("deviceSaveSecret", {
				scope: "project",
				name: secret.name,
				kind: String(secret.kind),
				value: secret.value,
			})) as unknown as TurnPorts["saveVisibleProjectSecret"],
		saveAccountWideSecret: (async (secret: {
			name: string;
			value: string;
			kind: unknown;
		}) =>
			session.port("deviceSaveSecret", {
				scope: "account",
				name: secret.name,
				kind: String(secret.kind),
				value: secret.value,
			})) as unknown as TurnPorts["saveAccountWideSecret"],
		// Recovery points (rewind) are not kept for local chats yet.
		ensureConversationCodePoint: async () => undefined,
		...(codexAccess
			? {}
			: {
					hasManagedCodexAuth: (async () =>
						false) as unknown as TurnPorts["hasManagedCodexAuth"],
				}),
		deferredApiTurnWorkspace: workspace,
		commitSessionTurn: async (owner) => {
			// A helper's work reaches its lead as its patch and ref (a writer)
			// or not at all (a reader in the lead's checkout): never committed here.
			if (!prepared || owner.parentSessionId) return undefined;
			const committed = await input.commit(
				prepared,
				owner.title?.trim() || "ytimesy local chat",
			);
			return committed?.notice
				? {
						notice: committed.notice,
						...(committed.changes ? { changes: committed.changes } : {}),
					}
				: undefined;
		},
	};
	return Object.assign(ports, { flush: box.flush });
}
