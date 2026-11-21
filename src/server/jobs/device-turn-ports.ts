import {
	type LocalProvider,
	localConnection,
	parseLocalConnectionId,
	parseLocalRevision,
} from "#/domain/local-route";
import type { PublicModelConnection } from "#/domain/model-connection";
import type { AgentToolWorkspace } from "../services/agent-tool-workspace";
import { TurnBoxLeaseLost, type TurnBoxTurnSession } from "./turn-box-client";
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
 * - helper chats (subagents), the fusion lead and Y are off: they create
 *   chats through the database, which a device does not reach.
 */

/** What of the harness a device turn does not run (they create chats through the database). */
export const DEVICE_VARIANT = {
	subagents: "off",
	lead: "off",
	y: "off",
} as const;

/**
 * Tools a device turn does not offer: helper chats, and what needs a cloud
 * machine or the database (project secrets and environments, push approval).
 * They stay in cloud chats; moving the chat there brings them. The canvas
 * runs here (its revision number comes through the edge).
 */
export const DEVICE_HIDDEN_TOOLS: readonly string[] = [
	"agent",
	"agent_send",
	"request_project_secret",
	"save_project_secret",
	"save_project_environment",
	"request_push_approval",
];

/** The user's model logins on this computer (the desktop's keychain). */
export type DeviceModelLogins = {
	apiKey(provider: LocalProvider): Promise<string | null>;
};

export class LocalLoginMissing extends Error {
	constructor(readonly provider: LocalProvider) {
		super(
			`No ${localConnection(provider).label.replace(" on this computer", "")} key on this computer. Add it in the desktop app (Settings › This computer), then send again.`,
		);
		this.name = "LocalLoginMissing";
	}
}

/** What a turn's local commit reports (shown in the chat). */
export type LocalCommit = (
	workspace: AgentToolWorkspace,
	message: string,
) => Promise<{ notice?: string } | undefined>;

export async function deviceTurnPorts(
	session: TurnBoxTurnSession,
	input: {
		readonly logins: DeviceModelLogins;
		readonly workspace: TurnPorts["deferredApiTurnWorkspace"];
		readonly commit: LocalCommit;
		readonly fetch?: typeof fetch;
		/** Another base URL for a provider (a local proxy the user runs; tests). */
		readonly modelBaseUrl?: Partial<Record<LocalProvider, string>>;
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
	const ports: TurnPorts = {
		...box,
		modelAccess: {
			loadConnection: async (_userId, connectionId) => connection(connectionId),
			// The provider's own API: the SDK appends its paths to this.
			baseUrl:
				input.modelBaseUrl?.[route.provider] ??
				localConnection(route.provider).baseUrl,
			apiKey,
			fetch: input.fetch ?? globalThis.fetch,
		},
		loadModelConnection: (async (_userId: string, id: string) =>
			connection(id)) as unknown as TurnPorts["loadModelConnection"],
		variantOverride: DEVICE_VARIANT,
		hiddenTools: DEVICE_HIDDEN_TOOLS,
		// One chat per worktree: nothing else runs in it.
		otherRunningTurnOnMachine: async () => false,
		writeAgentProjectSecrets: async () => undefined,
		// Recovery points (rewind) are not kept for local chats yet.
		ensureConversationCodePoint: async () => undefined,
		hasManagedCodexAuth: (async () =>
			false) as unknown as TurnPorts["hasManagedCodexAuth"],
		deferredApiTurnWorkspace: workspace,
		// A failed turn reports its result after it was settled, when the
		// edge no longer accepts the lease: nothing waits for it on a device.
		saveAgentTaskResultAndEvent: async (result) =>
			box.saveAgentTaskResultAndEvent(result).catch((error: unknown) => {
				if (error instanceof TurnBoxLeaseLost) return null;
				throw error;
			}),
		commitSessionTurn: async (owner) => {
			if (!prepared) return undefined;
			const committed = await input.commit(
				prepared,
				owner.title?.trim() || "ytimesy local chat",
			);
			return committed?.notice ? { notice: committed.notice } : undefined;
		},
	};
	return Object.assign(ports, { flush: box.flush });
}
