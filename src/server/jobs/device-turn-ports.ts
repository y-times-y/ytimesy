import { jsonSchema, type ToolSet, tool } from "ai";
import { APP_CUSTOMIZE_TOOL } from "#/domain/app-customize";
import { latestCanvasRevision } from "#/domain/canvas";
import type { HtmlPreviewPort } from "#/domain/html-render";
import {
	isLocalServer,
	LOCAL_CONTEXT_LARGE,
	parseLocalServerLogin,
	SMALL_CONTEXT_HIDDEN_TOOLS,
} from "#/domain/local-model-server";
import {
	isLocalSignInProvider,
	type LocalProvider,
	localConnection,
	parseLocalConnectionId,
	parseLocalRevision,
} from "#/domain/local-route";
import type { PublicModelConnection } from "#/domain/model-connection";
import {
	INSPECT_TOOL,
	type InspectInput,
	LOOK_SCREENS,
	LOOK_TOOL,
} from "#/domain/mods-self-check";
import { REDACTED_NAMES_VARIABLE } from "#/domain/project-secret";
import type { FileChangeEntry, SessionItem } from "#/domain/session-item";
import { managedAuth } from "../auth/codex-managed-auth";
import type { AgentToolWorkspace } from "../services/agent-tool-workspace";
import { materializeMessageAttachments } from "../services/message-attachments";
import { deviceCodexAccess } from "./device-codex";
import { openLocalModel } from "./device-local-models";
import { deviceMemoryPort, deviceNoSubagentMemory } from "./device-memory";
import {
	deviceMoveForTurn,
	type MoveHistorySource,
	type MoveSummary,
} from "./device-move-to-cloud";
import { deviceSubagentToolDeps } from "./device-subagent-deps";
import type { ChatBranchRecord } from "./device-workspace";
import { deviceXaiFetch, parseXaiLogin } from "./device-xai";
import { canWakeHelper, parkWaitingHelper } from "./local-delegation";
import { devicePushRequests, takeRefusedPush } from "./local-push-requests";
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
		/** `redacted`: the names of those that are replaced in what commands print. */
		load(values: Record<string, string>, redacted: readonly string[]) {
			loaded = {
				...values,
				...(redacted.length
					? { [REDACTED_NAMES_VARIABLE]: redacted.join(" ") }
					: {}),
			};
		},
		/** The harness writes secrets for this turn (a reader never does). */
		activate() {
			active = loaded;
		},
		commandEnv: () => ({ ...variables, ...active }),
	};
}
export type DeviceSecretMemory = ReturnType<typeof deviceSecretMemory>;

/** The user's model logins on this computer (the desktop's keychain). */
export type DeviceModelLogins = {
	/** A provider's key, or a plan's sign-in (its login, as JSON). */
	held(provider: LocalProvider): Promise<string | null>;
	/** Whether Grok here is on the person's plan (true) or an xAI key (false). */
	grokPlan?(): boolean;
	/** Keeps a plan's refreshed login (the keychain). */
	saveLogin?(provider: LocalProvider, login: string): Promise<void>;
};

export class LocalLoginMissing extends Error {
	constructor(readonly provider: LocalProvider) {
		super(
			isLocalSignInProvider(provider)
				? "This computer is not signed in to your ChatGPT plan. Sign in in the desktop app (Settings › This computer), then send again."
				: isLocalServer(provider)
					? `${localConnection(provider).label.replace(" on this computer", "")} is not set up on this computer. Add it in the desktop app (Settings › This computer), then send again.`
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
 * Seeing and checking a change to ytimesy itself. Any chat on this computer
 * gets `look` and the self-check once it changes the app. A chat whose folder
 * is the mods folder gets them for the whole turn (it edits that folder
 * directly). The app answers each call (its page is where the checks run).
 */
export type DeviceCustomize = {
	/** Whether this folder is the app's mods folder (that chat edits it directly). */
	readonly owns: (folder: string) => boolean;
	readonly start: (turnId: string) => Promise<void>;
	readonly afterTool: (turnId: string, tool: string) => Promise<string | null>;
	/** The turn ends: the person's before/after pictures, and the last good version back if the page is broken. Always null: it never keeps a turn open. */
	readonly beforeFinish: (turnId: string) => Promise<string | null>;
	/** What the app's page has at a point, for a selector, or as the app map (text). */
	readonly inspect: (request: InspectInput) => Promise<string>;
	readonly look: (screens: readonly string[]) => Promise<{
		readonly text: string;
		readonly images: readonly {
			readonly label: string;
			readonly base64: string;
		}[];
	}>;
};

/** A write or delete through app_customize: the turn is changing the app. */
export function appCustomizeWrites(input: unknown) {
	if (!input || typeof input !== "object") return false;
	const action = (input as { action?: unknown }).action;
	return action === "write" || action === "delete";
}

/** The `inspect` tool: what the page has, as text. */
export function inspectTool(customize: DeviceCustomize) {
	return tool({
		description: INSPECT_TOOL.description,
		inputSchema: jsonSchema<InspectInput>(
			INSPECT_TOOL.inputSchema as unknown as Parameters<typeof jsonSchema>[0],
		),
		execute: async (args: InspectInput) => customize.inspect(args),
		toModelOutput: ({ output }) => ({
			type: "content",
			value: [{ type: "text", text: output }],
		}),
	});
}

/** The `look` tool: pictures for the model, as images it sees. */
export function lookTool(customize: DeviceCustomize) {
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
	/** The app's own tool (app_customize), offered under its own description, not as a plugin's. */
	readonly builtIn?: boolean;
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
		/** Seeing a change to ytimesy: look and the self-check, for any chat here (DeviceCustomize). */
		readonly customize?: DeviceCustomize;
		/** Draws an inline page for html_preview (the desktop app's offscreen window). */
		readonly htmlPreview?: HtmlPreviewPort;
	},
): Promise<BoxTurnPorts> {
	const box = boxTurnPorts(session);
	const route = parseLocalRevision(session.turn.connection_revision);
	if (!route)
		throw new Error("This turn is not a local chat's: it cannot run here.");
	const held = await input.logins.held(route.provider);
	if (!held) throw new LocalLoginMissing(route.provider);
	const serverLogin = isLocalServer(route.provider)
		? parseLocalServerLogin(held)
		: null;
	if (isLocalServer(route.provider) && !serverLogin)
		throw new LocalLoginMissing(route.provider);
	// The person's own server: it runs, holds the model and gives it room.
	const localModel =
		serverLogin && isLocalServer(route.provider)
			? await openLocalModel({
					server: route.provider,
					login: serverLogin,
					modelId: session.turn.model_id,
					...(input.fetch ? { fetch: input.fetch } : {}),
				})
			: null;
	const credential = serverLogin ? (serverLogin.key ?? "local") : held;
	const connection = (id: string): PublicModelConnection | null => {
		const provider = parseLocalConnectionId(id);
		if (provider !== route.provider) return null;
		if (localModel && serverLogin)
			return {
				...localConnection(provider, { planModels: [localModel.model] }),
				baseUrl: serverLogin.url,
			};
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
					login: managedAuth(JSON.parse(credential)),
					save: async (login) =>
						input.logins.saveLogin?.("codex", JSON.stringify(login)),
					userId: session.turn.user_id,
					...(input.fetch ? { fetch: input.fetch } : {}),
				})
			: null;
	// Grok with the user's xAI sign-in (the Grok CLI's login, device-xai.ts):
	// the key's value is the login, and requests carry its refreshed token.
	const xaiLogin = route.provider === "xai" ? parseXaiLogin(credential) : null;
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
	/** Whether this chat's folder is the mods folder (it edits that folder directly). */
	let customizeTurn: Promise<boolean> | undefined;
	const editsModsFolder = () => {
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
	/** This turn wrote or deleted a customization, from any chat. */
	let changedTheApp = false;
	/** The check applies for the mods-folder chat, or once this turn changes the app. */
	const checking = async () => changedTheApp || (await editsModsFolder());
	const ports: TurnPorts = {
		...box,
		// A turn on this computer suggests in its own window: nothing of the
		// text leaves it, and the server does not meter a computer's own turns.
		deliverNextSuggestion: async (_turn, input) => {
			if (input.text)
				session.tapSuggestion({
					chatId: session.turn.session_id,
					messageId: input.item.id,
					text: input.text,
				});
		},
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
						if (!extra.length && !customize) return base;
						const tools: ToolSet = { ...base.tools };
						for (const entry of extra)
							tools[entry.name] = tool({
								description: entry.builtIn
									? entry.description
									: `[Plugin] ${entry.description || entry.name}`,
								inputSchema: jsonSchema(
									entry.inputSchema as Parameters<typeof jsonSchema>[0],
								),
								execute: async (toolInput: unknown) => {
									// The picture of the window before this write lands.
									if (
										customize &&
										entry.name === APP_CUSTOMIZE_TOOL &&
										appCustomizeWrites(toolInput)
									) {
										changedTheApp = true;
										await customize.start(turnId).catch(() => undefined);
									}
									return entry.call(toolInput, {
										cwd: prepared?.cwd ?? null,
									});
								},
							});
						if (customize) {
							// A chat in the mods folder can edit files before any tool
							// listed here runs. Any other chat gets look either way,
							// and its before-picture is taken at the first write.
							if (await editsModsFolder())
								await customize.start(turnId).catch(() => undefined);
							tools[LOOK_TOOL.name] = lookTool(customize);
							tools[INSPECT_TOOL.name] = inspectTool(customize);
						}
						return { ...base, tools };
					},
				}
			: {}),
		...(customize
			? {
					turnGuard: {
						active: checking,
						afterTool: async (name: string) =>
							(await checking()) ? customize.afterTool(turnId, name) : null,
						beforeFinish: async () =>
							(await checking()) ? customize.beforeFinish(turnId) : null,
					},
				}
			: {}),
		modelAccess: codexAccess ?? {
			loadConnection: async (_userId, connectionId) => connection(connectionId),
			// The provider's own API: the SDK appends its paths to this.
			baseUrl:
				serverLogin?.url ??
				input.modelBaseUrl?.[route.provider] ??
				localConnection(route.provider).baseUrl,
			apiKey: xaiLogin?.accessToken ?? credential,
			fetch: localModel?.fetch ?? xaiFetch ?? input.fetch ?? globalThis.fetch,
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
		...(input.htmlPreview ? { htmlPreview: input.htmlPreview } : {}),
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
		moveToCloud: deviceMoveForTurn(session, input),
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
		hiddenTools:
			localModel && (localModel.model.contextWindow ?? 0) < LOCAL_CONTEXT_LARGE
				? [...DEVICE_HIDDEN_TOOLS, ...SMALL_CONTEXT_HIDDEN_TOOLS]
				: DEVICE_HIDDEN_TOOLS,
		contentStaysHere: () => session.contentStaysHereNow(),
		...(session.queuedSends ? { queuedSends: session.queuedSends } : {}),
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
		planSpent: async (stopped) => (await session.planSpent?.(stopped)) ?? false,
		subscriptionAccounts: undefined,
		// A helper's report goes with finalize: the edge files it after.
		reportBeforeFinalize: true,
		// A writer's work reaches the chat's own worktree, then its branch.
		integrateHelperPatches: true,
		// Only this app wakes a helper on this computer.
		wakesHelpers: () => canWakeHelper(session),
		parkWaitingHelper: async (helper, items) =>
			parkWaitingHelper(session, helper, items),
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
				answer.secrets.filter((s) => s.kind === "runtime").map((s) => s.name),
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
			...devicePushRequests({
				port: (op, args) => session.port(op, args),
				take: () => takeRefusedPush(prepared?.cwd),
				markRequested: async (requestId) =>
					(await session.port("deviceMarkPushRequested", {
						requestId,
					})) as boolean,
			}),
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
