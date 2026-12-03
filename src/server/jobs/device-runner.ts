import { SessionItemId } from "#/domain/ids";
import type { LocalBrowserLink } from "#/domain/local-browser";
import type { DeviceCapabilities } from "#/domain/local-capabilities";
import {
	type LocalProvider,
	localConnectionId,
	parseLocalRevision,
} from "#/domain/local-route";
import { subscriptionTurnRevision } from "#/domain/subscription-turn";
import { TURN_BOX_DEVICE_WAIT_MS } from "#/domain/turn-box-protocol";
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
import { type LocalSendRequest, startLocalSend } from "./local-send";
import type { LocalTurnHooks } from "./local-turn-hooks";
import { localWorkspaceMachines } from "./local-workspace-machines";
import {
	DeviceEdgeClient,
	DeviceNotAuthorized,
	type LocalProgressEvent,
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
	/**
	 * How long each held wait for a queued turn lasts (the server's push). 0
	 * turns the push off: the poll alone claims.
	 */
	readonly waitMs?: number;
	readonly fetch?: typeof fetch;
	/** Tests: the clock the claim's timestamp is read from. */
	readonly now?: () => number;
	readonly env?: NodeJS.ProcessEnv;
	/** Another base URL for a provider (a local proxy the user runs; tests). */
	readonly modelBaseUrl?: Partial<Record<LocalProvider, string>>;
	/** The desktop app's built-in browser (the agent's browser tools drive it). */
	readonly browser?: LocalBrowserLink;
	/** Tests: shared machines and model loop. */
	readonly machines?: WorkspaceMachines;
	readonly run?: typeof runApiTurn;
	readonly onState?: (state: DeviceRunnerState) => void;
	/**
	 * This computer's turns hand their items to the app's own window as they
	 * are made, without waiting for the server (the window's copy; the server
	 * keeps the record).
	 */
	readonly onLocalProgress?: (event: LocalProgressEvent) => void;
	/**
	 * The desktop app's local store (docs/design/local-first-chats.md, phase
	 * 1): each turn is also written there, beside the server. Absent: today's
	 * behaviour, nothing written.
	 */
	readonly local?: LocalTurnHooks;
};

const DEFAULT_POLL_MS = 3_000;
/** After a push that found a turn, the next wait starts this much later (a full runner must not spin). */
const WATCH_REARM_MS = 1_000;
/** While the push answered within this long, the poll only runs every fifth tick (a missed push is still found). */
const WATCH_FRESH_MS = 30_000;

function sleepUnlessAborted(ms: number, signal: AbortSignal) {
	return new Promise<void>((resolve) => {
		if (signal.aborted) return resolve();
		const timer = setTimeout(done, ms);
		function done() {
			clearTimeout(timer);
			signal.removeEventListener("abort", done);
			resolve();
		}
		signal.addEventListener("abort", done, { once: true });
	});
}
const REGISTER_EVERY_MS = 20_000;
const SWEEP_EVERY_MS = 60_000;

/**
 * One log line of the runner's hops before a turn runs: when the app's send
 * woke the runner, when the claim went out and came back, when the run began.
 * Epoch ms and the turn id only.
 */
function deviceHops(hops: {
	turn: string;
	wakeAt: number;
	claimSentAt: number;
	claimedAt: number;
	runAt: number;
}) {
	console.log(JSON.stringify({ ytimesy: "device-hops", ...hops }));
}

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
	claimed: TurnBoxTurnSession,
	options: Pick<
		DeviceRunnerOptions,
		| "local"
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
	// With the local store on, the turn runs on a session that also writes
	// there (it forwards everything to the server session unchanged).
	const session = options.local?.session(claimed) ?? claimed;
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
	// Tool calls are journaled here: in memory, or in the local store when it
	// is on (an unanswered call after a crash is closed, never replayed).
	const journal = options.local?.journal?.(session) ?? memoryCommandJournal();
	try {
		await session.openSocket();
		const history = await session.history();
		return await withCommandJournal(journal, () =>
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
		...(options.now ? { now: options.now } : {}),
		...(options.onLocalProgress
			? { onLocalProgress: options.onLocalProgress }
			: {}),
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
	// Hop clocks (epoch ms, numbers only) for the first-word timing line, kept
	// per claimed turn (the dispatcher claims again before a turn's run starts).
	let lastWakeAt = 0;
	const claimClocks = new Map<string, { sentAt: number; gotAt: number }>();
	const dispatcher = new TurnDispatcher({
		concurrency: options.capacity ?? 2,
		claim: async () => {
			if (refused || stopped) return null;
			try {
				const sentAt = Date.now();
				const session = await client.claim();
				if (session)
					claimClocks.set(session.turn.id, { sentAt, gotAt: Date.now() });
				return session;
			} catch (error) {
				if (!refuse(error)) throw error;
				return null;
			}
		},
		run: async (session) => {
			running++;
			report();
			const clocks = claimClocks.get(session.turn.id);
			claimClocks.delete(session.turn.id);
			deviceHops({
				turn: session.turn.id,
				wakeAt: lastWakeAt,
				claimSentAt: clocks?.sentAt ?? 0,
				claimedAt: clocks?.gotAt ?? 0,
				runAt: Date.now(),
			});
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
	// The push: a held wait that answers the moment a turn is queued for this
	// computer (a send from the web or a phone), so the claim does not wait
	// for the next poll. It claims nothing; the claim below is unchanged
	// (identity, per-turn grant, single use). A missed or failed wait leaves
	// the poll to find the turn.
	const watching = new AbortController();
	let watchAnsweredAt = 0;
	const watchWaitMs = options.waitMs ?? TURN_BOX_DEVICE_WAIT_MS;
	const watch = async () => {
		let failures = 0;
		while (!stopped) {
			if (refused) {
				await sleepUnlessAborted(5_000, watching.signal);
				continue;
			}
			try {
				const queued = await client.waitForQueued(watchWaitMs, watching.signal);
				watchAnsweredAt = Date.now();
				failures = 0;
				if (queued) {
					dispatcher.wake();
					await sleepUnlessAborted(WATCH_REARM_MS, watching.signal);
				}
			} catch (error) {
				if (stopped) return;
				if (refuse(error)) {
					await sleepUnlessAborted(5_000, watching.signal);
					continue;
				}
				failures++;
				await sleepUnlessAborted(
					Math.min(30_000, 1_000 * 2 ** Math.min(failures, 5)),
					watching.signal,
				);
			}
		}
	};
	if (watchWaitMs > 0) void watch();
	let ticks = 0;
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
			() => {
				ticks++;
				if (
					watchWaitMs > 0 &&
					Date.now() - watchAnsweredAt < WATCH_FRESH_MS &&
					ticks % 5 !== 0
				)
					return;
				dispatcher.wake();
			},
			Math.max(1_000, options.pollMs ?? DEFAULT_POLL_MS),
		),
	];
	for (const timer of timers) timer.unref?.();
	dispatcher.wake();
	report();
	return {
		/**
		 * A send from this app's own window (local-first phase 2): the turn starts
		 * here at once and the same send is registered with the server in parallel
		 * (local-send.ts). Absent without the local store; a declined send (the
		 * local copy is not whole, a turn is running, ...) is sent the server's way.
		 */
		startLocal: options.local?.send
			? (request: LocalSendRequest) => {
					const send = options.local?.send;
					if (!send || refused || stopped)
						return Promise.resolve({
							started: false as const,
							reason: "not-eligible" as const,
						});
					return startLocalSend(
						{
							client,
							store: send.store,
							userId: send.userId,
							lastRoute: send.lastRoute,
							portCache: send.portCache,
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
							refused: (refusal) =>
								options.onLocalProgress?.({
									sessionId: refusal.chatId,
									turnId: refusal.turnId,
									items: [],
									settled: "failed",
									refused: { code: refusal.code, message: refusal.message },
								}),
						},
						request,
					);
				}
			: undefined,
		/** Claims at once (a send from this app), instead of at the next poll. */
		wake: () => {
			lastWakeAt = Date.now();
			dispatcher.wake();
		},
		/** Heartbeats now (a key or folder changed), so the web list is current. */
		refresh: () => void register(),
		async stop() {
			stopped = true;
			watching.abort();
			for (const timer of timers) clearInterval(timer);
			await dispatcher.drain();
			report();
		},
	};
}
