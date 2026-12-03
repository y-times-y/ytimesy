import { SessionItemId } from "#/domain/ids";
import type { DeviceCapabilities } from "#/domain/local-capabilities";
import type { LocalBrowserLink } from "#/domain/local-browser";
import {
	type LocalProvider,
	localConnectionId,
	parseLocalRevision,
} from "#/domain/local-route";
import { subscriptionTurnRevision } from "#/domain/subscription-turn";
import {
	memoryCommandJournal,
	withCommandJournal,
} from "../adapters/agent-task-command-receipts";
import type { ApiTurn } from "../adapters/api-turns";
import type { WorkspaceMachines } from "../services/workspace-machines";
import type { runApiTurn } from "./api-turn";
import { edgeTurnDeps, runBoxTurn, turnFromSession } from "./box-turn-loop";
import { runClaudeCodeOnComputer } from "./device-claude-code";
import {
	type DeviceModelLogins,
	deviceSecretMemory,
	deviceTurnPorts,
	LocalLoginMissing,
} from "./device-turn-ports";
import { deviceApiTurnWorkspace, localTurnCommit } from "./device-workspace";
import { sweepHelperForks } from "./local-helper-forks";
import { localWorkspaceMachines } from "./local-workspace-machines";
import {
	DeviceEdgeClient,
	DeviceNotAuthorized,
	type TurnBoxTurnSession,
} from "./turn-box-client";
import { TurnDispatcher } from "./turn-dispatcher";

/**
 * The user's computer as the runner of that user's local chats
 * (docs/local-execution.md). The desktop app starts it once paired: it
 * heartbeats, claims the turns queued for this device through the edge
 * (device identity), and runs each with the same loop as a turn runner box
 * (`runBoxTurn`), on this computer's folders and with the user's own model
 * logins. Progress, history and Stop go through the edge as for a box, so the
 * chat is the same in every browser.
 */

export type DeviceRunnerState = {
	readonly status: "running" | "stopped" | "refused";
	readonly running: number;
	readonly message?: string;
	/**
	 * The edge refused this computer's identity (expired, revoked, removed):
	 * pairing again is the only way on. The desktop app unpairs itself.
	 */
	readonly rejected?: true;
};

export type DeviceRunnerOptions = {
	readonly edgeUrl: string;
	/** The device identity (`ytdi1...`) the web app issued when the app paired. */
	readonly identity: string;
	readonly logins: DeviceModelLogins;
	/** Only folders the user picked in this app may be worked in. */
	readonly allowed: (folder: string) => boolean;
	/**
	 * Folders where the user turned the default-branch push guard off in the
	 * app. Everything else keeps the guard; the edge's word counts for nothing.
	 */
	readonly allowDefaultPush?: (folder: string) => boolean;
	readonly name?: string;
	readonly platform?: string;
	readonly version?: string;
	/**
	 * What this computer offers (providers, plan models, allowed folders),
	 * read at each heartbeat so the web composer can start a chat here from
	 * another device. Provider ids, model ids and folder paths only.
	 */
	readonly capabilities?: () => DeviceCapabilities;
	/** Local chats running at once (default 2). */
	readonly capacity?: number;
	readonly pollMs?: number;
	readonly fetch?: typeof fetch;
	readonly env?: NodeJS.ProcessEnv;
	/** Another base URL for a provider (a local proxy the user runs; tests). */
	readonly modelBaseUrl?: Partial<Record<LocalProvider, string>>;
	/** The desktop app's built-in browser (the agent's browser tools drive it). */
	readonly browser?: LocalBrowserLink;
	/** Tests: shared machines and model loop. */
	readonly machines?: WorkspaceMachines;
	readonly run?: typeof runApiTurn;
	readonly onState?: (state: DeviceRunnerState) => void;
};

const DEFAULT_POLL_MS = 3_000;
const REGISTER_EVERY_MS = 20_000;
const SWEEP_EVERY_MS = 60_000;

/** A turn that could not start here is ended with the reason shown in the chat. */
async function failBeforeStart(session: TurnBoxTurnSession, message: string) {
	const history = await session.history().catch(() => null);
	const items = [
		...(history?.items ?? []),
		{
			kind: "error" as const,
			id: SessionItemId(`${session.turn.id}:device`),
			message,
		},
	];
	await session.finalize("failed", items).catch(() => null);
}

/** The turn row a device step runs on: its local route as the connection. */
function localTurn(session: TurnBoxTurnSession, turn: ApiTurn): ApiTurn {
	const route = parseLocalRevision(session.turn.connection_revision);
	if (!route) return turn;
	// The ChatGPT plan runs as a plan turn (the Codex runtime), with this
	// computer's login as its model access (device-codex.ts).
	if (route.provider === "codex") {
		const reasoning = (turn.settings as { reasoning?: unknown } | null)
			?.reasoning;
		return {
			...turn,
			connection_id: null,
			connection_revision: subscriptionTurnRevision(
				typeof reasoning === "string" ? reasoning : undefined,
				false,
			),
		};
	}
	return { ...turn, connection_id: localConnectionId(route.provider) };
}

export async function runDeviceTurn(
	session: TurnBoxTurnSession,
	options: Pick<
		DeviceRunnerOptions,
		| "logins"
		| "allowed"
		| "allowDefaultPush"
		| "fetch"
		| "env"
		| "machines"
		| "browser"
		| "run"
		| "modelBaseUrl"
	>,
) {
	// Claude Code: the user's own CLI runs the whole turn in the worktree.
	if (
		parseLocalRevision(session.turn.connection_revision)?.provider ===
		"claude-code"
	)
		return runClaudeCodeOnComputer(session, {
			allowed: options.allowed,
			...(options.allowDefaultPush
				? { allowDefaultPush: options.allowDefaultPush }
				: {}),
			...(options.env ? { env: options.env } : {}),
			...(options.browser ? { browser: options.browser } : {}),
		});
	// The chat's project secrets, in this turn's memory only: the ports load
	// them from the edge, the commands receive them as variables.
	const secrets = deviceSecretMemory();
	let ports: Awaited<ReturnType<typeof deviceTurnPorts>>;
	try {
		ports = await deviceTurnPorts(session, {
			secrets,
			logins: options.logins,
			workspace: deviceApiTurnWorkspace({
				session,
				allowed: options.allowed,
				env: options.env,
				variables: secrets,
				...(options.allowDefaultPush
					? { allowDefaultPush: options.allowDefaultPush }
					: {}),
			}),
			commit: localTurnCommit(options.env),
			...(options.env ? { env: options.env } : {}),
			...(options.fetch ? { fetch: options.fetch } : {}),
			...(options.modelBaseUrl ? { modelBaseUrl: options.modelBaseUrl } : {}),
		});
	} catch (error) {
		await failBeforeStart(
			session,
			error instanceof LocalLoginMissing
				? error.message
				: "This chat cannot run on this computer.",
		);
		return "failed" as const;
	}
	const browserTurn = options.browser?.turn(
		session.turn.session_id,
		session.turn.id,
	);
	const machines =
		options.machines ??
		localWorkspaceMachines({
			env: options.env,
			extraEnv: secrets.commandEnv,
			...(browserTurn ? { browser: browserTurn } : {}),
		});
	const deps = edgeTurnDeps(session, ports, options.run);
	// Tool calls are journaled here, in memory: a device has no database.
	try {
		await session.openSocket();
		const history = await session.history();
		return await withCommandJournal(memoryCommandJournal(), () =>
			runBoxTurn(
				machines,
				localTurn(session, turnFromSession(session, history)),
				{
					...deps,
					reread: async (turnId, leaseId, why) => {
						const next = await deps.reread(turnId, leaseId, why);
						return next ? localTurn(session, next) : null;
					},
				},
			),
		);
	} finally {
		browserTurn?.end();
		await ports.flush().catch(() => undefined);
	}
}

export function startDeviceRunner(options: DeviceRunnerOptions) {
	const client = new DeviceEdgeClient({
		edgeUrl: options.edgeUrl,
		identity: options.identity,
		...(options.fetch ? { fetch: options.fetch } : {}),
	});
	let running = 0;
	let refused: string | null = null;
	let rejected = false;
	let stopped = false;
	const report = () =>
		options.onState?.({
			status: stopped ? "stopped" : refused ? "refused" : "running",
			running,
			...(refused ? { message: refused } : {}),
			...(rejected ? { rejected: true as const } : {}),
		});
	const refuse = (error: unknown) => {
		if (!(error instanceof DeviceNotAuthorized)) return false;
		refused = error.message;
		rejected = true;
		report();
		return true;
	};
	const dispatcher = new TurnDispatcher({
		concurrency: options.capacity ?? 2,
		claim: async () => {
			if (refused || stopped) return null;
			try {
				return await client.claim();
			} catch (error) {
				if (!refuse(error)) throw error;
				return null;
			}
		},
		run: async (session) => {
			running++;
			report();
			try {
				await runDeviceTurn(session, options);
			} finally {
				running--;
				report();
			}
		},
		onError: () => undefined,
	});
	const register = async () => {
		if (stopped) return;
		try {
			const ok = await client.register({
				running,
				...(options.name ? { name: options.name } : {}),
				...(options.platform ? { platform: options.platform } : {}),
				...(options.version ? { version: options.version } : {}),
				...(options.capabilities
					? { capabilities: options.capabilities() }
					: {}),
			});
			if (!ok) {
				refused =
					"This computer was removed from your account, or local chats are off. Turn on Run chats here to connect it again.";
				rejected = true;
				report();
			} else if (refused) {
				refused = null;
				rejected = false;
				report();
			}
		} catch {
			// Offline: the next heartbeat tries again; the turns wait in the cloud.
		}
	};
	void register();
	// Finished writers' worktrees go while nothing runs here (a turn that
	// starts later adds its own back).
	const sweep = () => {
		if (running === 0 && !stopped)
			sweepHelperForks(options.env ? { env: options.env } : {});
	};
	const timers = [
		setInterval(() => void register(), REGISTER_EVERY_MS),
		setInterval(sweep, SWEEP_EVERY_MS),
		setInterval(
			() => dispatcher.wake(),
			Math.max(1_000, options.pollMs ?? DEFAULT_POLL_MS),
		),
	];
	for (const timer of timers) timer.unref?.();
	dispatcher.wake();
	report();
	return {
		/** Claims at once (a send from this app), instead of at the next poll. */
		wake: () => dispatcher.wake(),
		/** Heartbeats now (a key or folder changed), so the web list is current. */
		refresh: () => void register(),
		async stop() {
			stopped = true;
			for (const timer of timers) clearInterval(timer);
			await dispatcher.drain();
			report();
		},
	};
}
