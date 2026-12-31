import { isClaudeCommandId } from "#/domain/background-command";
import type { WakeLineView } from "#/domain/chat-wake";
import type { DeviceToHub, HubToDevice } from "#/domain/device-hub-protocol";
import type { HtmlPreviewPort } from "#/domain/html-render";
import { SessionItemId } from "#/domain/ids";
import type { LocalBrowserLink } from "#/domain/local-browser";
import type { DeviceCapabilities } from "#/domain/local-capabilities";
import type { LocalComputerLink, TurnOrigin } from "#/domain/local-computer";
import {
	type LocalProvider,
	localConnectionId,
	parseLocalRevision,
	parseLocalRouteId,
} from "#/domain/local-route";
import type { ReplyRenderer } from "#/domain/mod-reply-blocks";
import {
	fromBase64Url,
	openSealed,
	type SealingKey,
	sealedContext,
} from "#/domain/sealed-box";
import { sessionItemsFromUnknown } from "#/domain/session-item";
import { localSubagentModels } from "#/domain/subagent-model-choice";
import { subscriptionTurnRevision } from "#/domain/subscription-turn";
import type { DeviceMoveRequest } from "#/domain/turn-box-protocol";
import type { ComputerThreadEnd } from "../../domain/computer-thread-end";
import {
	memoryCommandJournal,
	withCommandJournal,
} from "../adapters/agent-task-command-receipts";
import { apiReasoningEffort } from "../adapters/api-reasoning-effort";
import type { ApiTurn } from "../adapters/api-turns";
import { STOPPED_COMMAND_STATUS } from "../services/api-agent-command-tools";
import {
	observeBackgroundCommands,
	stopBackgroundCommand,
} from "../services/background-command-observation";
import { abortLiveTurn } from "../services/live-turn-abort";
import { peerPaidAnswer } from "../services/thread-peer-paid";
import type { WorkspaceMachines } from "../services/workspace-machines";
import { withLocalThreads } from "../services/y-squared-local-deps";
import type { runApiTurn } from "./api-turn";
import { edgeTurnDeps, runBoxTurn, turnFromSession } from "./box-turn-loop";
import {
	forgetClaudeSession,
	runClaudeCodeOnComputer,
	startClaudeAhead,
	stop as stopClaudeCli,
} from "./device-claude-code";
import { DeviceHubClient, type HubSocketFactory } from "./device-hub-client";
import { type LiveReadOptions, LiveReadService } from "./device-live-reads";
import type { MoveSummary } from "./device-move-to-cloud";
import {
	type DeviceCustomize,
	type DeviceExtraTool,
	type DeviceModelLogins,
	deviceSecretMemory,
	deviceTurnPorts,
	LocalLoginMissing,
} from "./device-turn-ports";
import { turnIsYSquared } from "./device-turn-role";
import {
	deviceApiTurnWorkspace,
	localTurnCommit,
	portCommitAuthor,
	removeLeftWorktrees,
} from "./device-workspace";
import { createLocalBackgroundWake } from "./local-background-wake";
import { createChangeNotice } from "./local-change-notice";
import { createLocalChatWakes } from "./local-chat-wakes";
import {
	type ClaudePids,
	createLocalClaudeBackground,
	type LocalClaudeBackground,
} from "./local-claude-background";
import { createKeptClaudes, type KeptClaudes } from "./local-claude-kept";
import { noteLocalTurnFailure } from "./local-failure-sink";
import { sweepHelperForks } from "./local-helper-forks";
import {
	createLocalHelpers,
	type LocalHelpersLink,
} from "./local-helper-runner";
import { createLocalHelperWaits } from "./local-helper-waits";
import { type LocalOnlyMove, localOnlyPorts } from "./local-only-ports";
import { createLocalOwnModel, type LocalOwnModel } from "./local-own-model";
import { type LocalPlanSwitch, runWithPlanSwitch } from "./local-plan-switch";
import {
	createLocalQueue,
	type LocalSubmitOptions,
	type QueuedSendsLink,
} from "./local-queue";
import {
	chatSettled,
	type LocalSendRequest,
	resumeOutbox,
	runsLocalOnly,
	startLocalSend,
} from "./local-send";
import { settleInterrupted } from "./local-settle";
import { createThreadEnds } from "./local-thread-ends";
import {
	guardLocalTurn,
	type LocalTurnGuardOptions,
	liveLocalTurns,
} from "./local-turn-guard";
import type { LocalTurnHooks } from "./local-turn-hooks";
import { createLocalTurnRegistry } from "./local-turn-registry";
import {
	localWorkspaceId,
	localWorkspaceMachines,
} from "./local-workspace-machines";
import { createMovedTurnRest } from "./moved-turn-rest";
import { oneAtATime } from "./one-at-a-time";
import {
	DeviceEdgeClient,
	DeviceNotAuthorized,
	type LocalProgressEvent,
	TurnBoxTurnSession,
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
	/** Turns a folder id the server holds (`folder:...`) into this computer's path; null: not one of ours. */
	readonly resolveFolder?: (folder: string) => string | null;
	/**
	 * Folders where the user turned the default-branch push guard off in the
	 * app. Everything else keeps the guard; the edge's word counts for nothing.
	 */
	readonly allowDefaultPush?: (folder: string) => boolean;
	/** Folders the app owns and edits live (deviceApiTurnWorkspace's worksInPlace). */
	readonly worksInPlace?: (folder: string) => boolean;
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
	/** The claim poll's base interval while the hub socket is down (the fallback). */
	readonly pollMs?: number;
	/**
	 * The standing connection to the edge's DeviceHub (device-hub-client.ts):
	 * the server's push, presence and live reads. Absent: the HTTP heartbeat
	 * and claim poll alone, as before the hub. With it, those run only while
	 * the socket is down.
	 */
	readonly hub?: DeviceHubOptions;
	/** The HTTP heartbeat's interval while the hub socket is down (tests shorten it). */
	readonly registerMs?: number;
	readonly fetch?: typeof fetch;
	/** Tests: the clock the claim's timestamp is read from. */
	readonly now?: () => number;
	readonly env?: NodeJS.ProcessEnv;
	/** The app's memory folder (`<userData>/memory`): memory for chats on this computer lives there. */
	readonly memoryDir?: string;
	/** Tools this computer adds to its own chats (the desktop app's allowed full-access plugins). */
	readonly extraTools?: () => Promise<readonly DeviceExtraTool[]>;
	/** The reply-block renderers of this computer's running mods, for a local-only chat's agent. */
	readonly replyRenderers?: () => readonly ReplyRenderer[];
	/** The desktop app's Customize chat: its look tool and self-check. */
	readonly customize?: DeviceCustomize;
	/** The desktop app's offscreen window: draws an inline page for html_preview (html-render.ts). */
	readonly htmlPreview?: HtmlPreviewPort;
	/** Another base URL for a provider (a local proxy the user runs; tests). */
	readonly modelBaseUrl?: Partial<Record<LocalProvider, string>>;
	/** The bounds of the guard around a turn this window started (local-turn-guard.ts); the defaults in the app. */
	readonly turnGuard?: LocalTurnGuardOptions;
	/** Where the app notes the commands Claude Code left running, for its next launch to tidy. */
	readonly claudeBackgroundFile?: string;
	/** The processes that hold them changed: the app ends those itself if this runner cannot. */
	readonly onClaudePids?: (pids: ClaudePids) => void;
	/** What keeps a Claude Code CLI after its turn while its commands run (set by the runner itself). */
	readonly claudeBackground?: LocalClaudeBackground;
	/** Where a Claude Code CLI waits for its chat's next message (set by the runner itself). */
	readonly claudeKept?: KeptClaudes;
	/** This computer is low on memory: no Claude Code waits on it. */
	readonly lowMemory?: () => Promise<boolean>;
	/** How long one waits (tests shorten it). */
	readonly claudeIdleMs?: number;
	/** The desktop app's built-in browser (the agent's browser tools drive it). */
	readonly browser?: LocalBrowserLink;
	/** The desktop app's opt-in computer use on a Mac (the agent's computer tools drive its helper). */
	readonly computer?: LocalComputerLink;
	/** The desktop app's native "move this chat to the cloud?" dialog (the person alone can answer it). */
	readonly confirmMove?: (summary: MoveSummary) => Promise<boolean>;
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
	/** How a settled turn's thread ended, for the person's phone; null when the server knows it, or nothing is to be said. */
	readonly threadEnd?: (
		event: LocalProgressEvent & {
			readonly settled: NonNullable<LocalProgressEvent["settled"]>;
		},
	) => ComputerThreadEnd | null;
	/**
	 * The desktop app's local store (docs/design/local-first-chats.md, phase
	 * 1): each turn is also written there, beside the server. Absent: today's
	 * behaviour, nothing written.
	 */
	readonly local?: LocalTurnHooks;
};

/** What a person does to a message waiting on this computer. */
export type QueuedChange = {
	readonly chatId: string;
	readonly messageId: string;
	readonly act: "send" | "edit" | "remove";
	/** The rewritten text (always for an edit; for Send now when it was being edited). */
	readonly text?: string;
};

export type DeviceHubOptions = {
	readonly socket?: HubSocketFactory;
	/** Live reads: absent, the computer answers none (every read is refused). */
	readonly reads?: Omit<LiveReadOptions, "edgeKey" | "deviceId" | "account">;
	/**
	 * The transit queue: opens a sealed message with the computer's key and
	 * stores it. Absent: sealed messages are left alone (they expire).
	 * `store` must make the message durable BEFORE it resolves: the ack, and so
	 * the server's deletion, follows it.
	 */
	readonly inbox?: {
		readonly keys: () => readonly SealingKey[];
		readonly store: (message: {
			rowId: string;
			chatId: string;
			messageId: string;
			plaintext: Uint8Array;
		}) => Promise<void>;
	};
	/** The sealing public key published at connect (the first of `inbox.keys`, when there is one). */
	readonly publicKey?: () => string | undefined;
	readonly pingMs?: number;
	readonly livenessMs?: number;
	readonly presenceMs?: number;
	readonly backoff?: { minMs: number; maxMs: number };
	readonly stableMs?: number;
	readonly random?: () => number;
};

/** A pull with no answer after this long no longer holds back the next (the store keeps one copy either way). */
const INBOX_PULL_GIVE_UP_MS = 30_000;

const DEFAULT_POLL_MS = 3_000;
/** A Super agent's interrupt waits this long for the stopped turn to be over; its message then waits in the queue. */
const STOPPED_TURN_WAIT_MS = 15_000;
/** With the socket up a missed push is still found, but only this rarely (a push lost in flight is also covered by the claim at every reconnect). */
const HUB_SAFETY_POLL_MS = 10 * 60_000;
/** The fallback poll slows only after a long outage: doubling each 10 minutes of downtime, up to this. */
const FALLBACK_POLL_MAX_MS = 15_000;
const FALLBACK_SLOWS_EVERY_MS = 10 * 60_000;

/**
 * How long the HTTP fallback waits between claims while the hub socket is down.
 * A new thread (started from the Super agent, the web or a phone) waits for
 * the next poll, so the poll stays at its base for the first minutes of an
 * outage (it used to double every 30 s and reached 15 s, which made a new
 * thread take up to 15 s to start whenever the socket was not up, as in a
 * development run with no hub). It slows only for a long outage, to spare the server.
 */
export function fallbackPollDelayMs(baseMs: number, downMs: number) {
	const base = Math.max(1_000, baseMs);
	const slowed =
		base * 2 ** Math.floor(Math.max(0, downMs) / FALLBACK_SLOWS_EVERY_MS);
	return Math.min(slowed, Math.max(base, FALLBACK_POLL_MAX_MS));
}

const REGISTER_EVERY_MS = 20_000;
/** The first heartbeat waits this long, so a runner replaced as it starts sends none. */
const FIRST_REGISTER_MS = 250;
/** A heartbeat with no answer for this long no longer holds the next one back. */
const REGISTER_STUCK_MS = 30_000;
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
/**
 * What a turn that found no login on this computer reports to the diagnostics
 * log: a class name only (the provider, and whether the app listed that login
 * as connected: "Lost" means it did, the runner still held none). No message.
 */
export function loginMissingFailure(
	error: LocalLoginMissing,
	offered: readonly string[],
): Error {
	const provider =
		error.provider.charAt(0).toUpperCase() + error.provider.slice(1);
	const reported = new Error("login missing");
	reported.name = `${provider}Login${offered.includes(error.provider) ? "Lost" : "Missing"}Error`;
	return reported;
}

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
export function localTurn(session: TurnBoxTurnSession, turn: ApiTurn): ApiTurn {
	const route = parseLocalRevision(session.turn.connection_revision);
	if (!route) return turn;
	// The ChatGPT plan runs as a plan turn (the Codex runtime), with this
	// computer's login as its model access (device-codex.ts). The plan turn's
	// revision carries the effort and the speed the composer chose (Fast is
	// the plan's priority tier).
	if (route.provider === "codex") {
		const settings = turn.settings as {
			reasoning?: unknown;
			speed?: unknown;
		} | null;
		const reasoning = settings?.reasoning;
		return {
			...turn,
			connection_id: null,
			connection_revision: subscriptionTurnRevision(
				typeof reasoning === "string" ? reasoning : undefined,
				settings?.speed === "fast",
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
		| "resolveFolder"
		| "allowDefaultPush"
		| "worksInPlace"
		| "fetch"
		| "env"
		| "memoryDir"
		| "extraTools"
		| "customize"
		| "htmlPreview"
		| "capabilities"
		| "claudeBackground"
		| "claudeKept"
		| "machines"
		| "browser"
		| "computer"
		| "confirmMove"
		| "run"
		| "modelBaseUrl"
		| "turnGuard"
	> & {
		/** A turn whose subscription is used up goes on with the next one (local-plan-switch.ts). */
		readonly planSwitch?: LocalPlanSwitch;
	},
	/** Where the turn was started: only a turn started in this window uses computer use without a fresh yes for every app. */
	origin: TurnOrigin = "remote",
) {
	// With the local store on, the turn runs on a session that also writes
	// there (it forwards everything to the server session unchanged).
	claimed.folderResolver = options.resolveFolder ?? null;
	// Helpers of a chat whose content stays here: the turn gets the app's helper store.
	const helpers = options.local?.helpers;
	await helpers?.attach(claimed).catch(() => undefined);
	try {
		return await runDeviceTurnOnSession(claimed, options, origin);
	} finally {
		helpers?.detach(claimed);
	}
}

async function runDeviceTurnOnSession(
	claimed: TurnBoxTurnSession,
	options: Parameters<typeof runDeviceTurn>[1],
	origin: TurnOrigin,
) {
	const stored = options.local?.session(claimed) ?? claimed;
	// A turn this window started always ends in the store (local-turn-guard.ts).
	// A claimed one is the server's to settle (its lease expires and it is given
	// back), so it is not guarded here.
	if (origin !== "window") {
		liveLocalTurns.add(stored.turn.id);
		try {
			return await runDeviceTurnWatched(stored, options, origin);
		} finally {
			liveLocalTurns.delete(stored.turn.id);
		}
	}
	return guardLocalTurn(
		stored,
		(watched) => {
			const run = (session: TurnBoxTurnSession) =>
				runDeviceTurnWatched(session, options, origin);
			return options.planSwitch
				? runWithPlanSwitch(watched, options.planSwitch, run)
				: run(watched);
		},
		options.turnGuard,
	);
}

async function runDeviceTurnWatched(
	session: TurnBoxTurnSession,
	options: Parameters<typeof runDeviceTurn>[1],
	origin: TurnOrigin,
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
			...(options.local?.chatBranch
				? { chatBranch: options.local.chatBranch }
				: {}),
			...(options.env ? { env: options.env } : {}),
			...(options.browser ? { browser: options.browser } : {}),
			...(options.computer ? { computer: options.computer, origin } : {}),
			...(options.memoryDir ? { memoryDir: options.memoryDir } : {}),
			...(options.extraTools ? { extraTools: options.extraTools } : {}),
			...(options.customize ? { customize: options.customize } : {}),
			...(options.worksInPlace ? { worksInPlace: options.worksInPlace } : {}),
			...(options.htmlPreview ? { htmlPreview: options.htmlPreview } : {}),
			...(options.claudeBackground
				? { background: options.claudeBackground }
				: {}),
			...(options.claudeKept ? { kept: options.claudeKept } : {}),
			...(options.local?.history ? { history: options.local.history } : {}),
			...(options.confirmMove ? { confirmMove: options.confirmMove } : {}),
		});
	forgetClaudeSession(options.env ?? process.env, session.turn.session_id);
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
				...(options.local?.importedChat
					? { carryUncommitted: options.local.importedChat }
					: {}),
				...(options.allowDefaultPush
					? { allowDefaultPush: options.allowDefaultPush }
					: {}),
				...(options.worksInPlace ? { worksInPlace: options.worksInPlace } : {}),
				...(options.local?.chatBranch
					? { chatBranch: options.local.chatBranch }
					: {}),
			}),
			commit: localTurnCommit(
				options.env,
				portCommitAuthor(session),
				options.local?.chatBranch,
			),
			...(options.local?.chatBranch
				? { chatBranch: options.local.chatBranch }
				: {}),
			...(options.local?.history ? { history: options.local.history } : {}),
			...(options.confirmMove ? { confirmMove: options.confirmMove } : {}),
			...(options.env ? { env: options.env } : {}),
			...(options.fetch ? { fetch: options.fetch } : {}),
			...(options.modelBaseUrl ? { modelBaseUrl: options.modelBaseUrl } : {}),
			...(options.memoryDir ? { memoryDir: options.memoryDir } : {}),
			...(options.extraTools ? { extraTools: options.extraTools } : {}),
			...(options.customize ? { customize: options.customize } : {}),
			...(options.htmlPreview ? { htmlPreview: options.htmlPreview } : {}),
		});
		// A computer's Y² reads its threads from this computer's store (phase 3).
		if (options.local?.threads && ports.ySquaredToolDeps)
			ports = {
				...ports,
				ySquaredToolDeps: withLocalThreads(
					ports.ySquaredToolDeps,
					options.local.threads,
				),
			};
	} catch (error) {
		if (error instanceof LocalLoginMissing)
			noteLocalTurnFailure(
				loginMissingFailure(error, options.capabilities?.().providers ?? []),
			);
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
	// Opt-in computer use: never in a Y² (it has no tools that act). The chat's
	// role decides: the ports carry Y² tool deps for every turn the server registered.
	const computerAllowed =
		options.computer &&
		(options.computer.available?.() ?? true) &&
		!(await turnIsYSquared(session));
	const computerOn = computerAllowed && (options.computer?.enabled?.() ?? true);
	const computerTurn = computerOn
		? options.computer?.turn(session.turn.session_id, session.turn.id, origin)
		: undefined;
	// The switch is off: the turn is told computer use exists and can ask for it.
	const computerOff = Boolean(computerAllowed && !computerOn);
	const machines =
		options.machines ??
		localWorkspaceMachines({
			env: options.env,
			extraEnv: secrets.commandEnv,
			...(browserTurn ? { browser: browserTurn } : {}),
			...(computerTurn ? { computer: computerTurn } : {}),
			...(computerOff ? { computerOff: true } : {}),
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
		computerTurn?.end();
		await ports.flush().catch(() => undefined);
	}
}

export function startDeviceRunner(options: DeviceRunnerOptions) {
	// A chat of this computer changed: the hub is told (a chat id and a counter,
	// no content) so a browser that has it open reads it live now.
	let tellHub: (
		chatId: string,
		n: number,
		ended?: ComputerThreadEnd,
	) => boolean = () => false;
	const threadEnds = createThreadEnds((chatId, end) => tellHub(chatId, 0, end));
	const notice = options.hub
		? createChangeNotice({ send: (chatId, n) => tellHub(chatId, n) })
		: null;
	const onLocalProgress =
		options.onLocalProgress || notice
			? (event: LocalProgressEvent) => {
					options.onLocalProgress?.(event);
					notice?.changed(event.sessionId);
					const { settled } = event;
					if (settled && options.hub)
						threadEnds.ended(
							event.turnId,
							event.sessionId,
							() => options.threadEnd?.({ ...event, settled }) ?? null,
						);
				}
			: undefined;
	/** Renewed in place (`renewIdentity`): every later call and connection presents the newest. */
	let identity = options.identity;
	const client = new DeviceEdgeClient({
		edgeUrl: options.edgeUrl,
		get identity() {
			return identity;
		},
		...(options.fetch ? { fetch: options.fetch } : {}),
		...(options.now ? { now: options.now } : {}),
		...(onLocalProgress ? { onLocalProgress } : {}),
	});
	let running = 0;
	/** The helper link of this launch (local-helper-runner.ts); turns run with it in `local`. */
	let helperLink: LocalHelpersLink | undefined;
	/** What a helper of a chat that stays here may run on, as this computer offers it now. */
	const helperModels = () =>
		localSubagentModels(
			options.capabilities?.() ?? null,
			options.logins.grokPlan?.(),
		);
	/**
	 * The person's "Ask before using a paid key", read now (with a heartbeat):
	 * an answer kept from before could be the one they just changed.
	 */
	const askBeforePaid = async () => {
		client.askBeforePaid = undefined;
		await client
			.register({ ...heartbeat(), readPaidSetting: true })
			.catch(() => false);
		return client.askBeforePaid ?? true;
	};
	const planSwitch: LocalPlanSwitch = {
		models: helperModels,
		// Read now, with a heartbeat; an app that is offline goes by the default.
		enabled: async () => {
			client.switchesModels = undefined;
			await client
				.register({ ...heartbeat(), readPaidSetting: true })
				.catch(() => false);
			return client.switchesModels ?? true;
		},
		moved: (from, to) => {
			forgetClaudeSession(options.env ?? process.env, from.session_id);
			ownModel?.moved(from, to);
		},
		...(options.now ? { now: options.now } : {}),
	};
	const turnOptions = () => ({
		...options,
		planSwitch,
		...(helperLink && options.local
			? { local: { ...options.local, helpers: helperLink } }
			: {}),
		...(claudeBackground ? { claudeBackground } : {}),
		...(claudeKept ? { claudeKept } : {}),
	});
	/** A turn here keeps its wakes in the app, a chat's own and its helpers' alike. */
	const keepWakesOf = (session: TurnBoxTurnSession) => {
		const chatId = session.turn.session_id;
		if (!chatWakes) return;
		const helperWaits = helperLink?.isHelper(chatId) ? waits : null;
		session.localWakes = {
			answer: (input) => chatWakes.answer(chatId, input),
			waiting: () => chatWakes.waiting(chatId).length,
			...(helperWaits
				? { waitsFor: (items) => helperWaits.waitsFor(chatId, items) }
				: {}),
		};
	};
	/** read_thread and message_thread of a chat kept here: the app's own store and queue answer. */
	const reachThreadsOf = (session: TurnBoxTurnSession) => {
		const chatId = session.turn.session_id;
		if (!threadPeers) return;
		session.localThreads = {
			read: (id) => threadPeers.read(chatId, id),
			send: (message) => threadPeers.send(chatId, message),
		};
	};
	/** A wake or a command's exit, to the chat's queue or the helper's host. */
	const wakeChat = async (request: LocalSendRequest) => {
		if (helperLink?.isHelper(request.chatId))
			return { started: helperLink.wake(request.chatId, request.text) };
		// On the model the chat is on now: its agent may have changed it before it slept.
		return submitToQueue(request) ?? null;
	};
	/** The app's queue behind a turn's chat: what the person sends now reaches the turn. */
	const queuedSendsOf = (session: TurnBoxTurnSession) => {
		const queue = localQueue;
		const chatId = session.turn.session_id;
		if (!queue || !chatId) return;
		keepWakesOf(session);
		reachThreadsOf(session);
		session.localOwnModel = ownModel;
		session.queuedSends = {
			waiting: () => queue.waiting(chatId).length,
			released: () => queue.released(chatId),
			taken: (messageId) => queue.taken(chatId, messageId),
			onRelease: (listener) => queue.onRelease(chatId, listener),
		} satisfies QueuedSendsLink;
	};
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
				queuedSendsOf(session);
				// Claimed from the edge: started from the web, a phone or the server, not in this window.
				await runDeviceTurn(session, turnOptions(), "remote");
			} finally {
				running--;
				report();
			}
		},
		// A turn that threw was swallowed here without a trace: the error's class
		// only (never its text, which can carry paths) goes to the log.
		onError: (error) =>
			console.warn(
				JSON.stringify({
					ytimesy: "device-turn-error",
					error: error instanceof Error ? error.name : "unknown",
				}),
			),
	});
	/** What this computer offers, and what the last HTTP heartbeat said it does. */
	const offered = () => JSON.stringify(options.capabilities?.() ?? null);
	const heartbeat = () => {
		const publicKey = options.hub?.publicKey?.();
		return {
			running,
			...(options.name ? { name: options.name } : {}),
			...(options.platform ? { platform: options.platform } : {}),
			...(options.version ? { version: options.version } : {}),
			...(options.capabilities ? { capabilities: options.capabilities() } : {}),
			...(publicKey ? { publicKey } : {}),
		};
	};
	let registered: string | null = null;
	/** When the heartbeat on its way was sent; null: none is. */
	let registeringSince: number | null = null;
	/**
	 * One heartbeat at a time: of two side by side the older list of logins can
	 * land last. What changed meanwhile goes in the next one, right after.
	 */
	const register = async (): Promise<void> => {
		if (stopped) return;
		if (
			registeringSince !== null &&
			Date.now() - registeringSince < REGISTER_STUCK_MS
		)
			return;
		const since = Date.now();
		registeringSince = since;
		const offer = offered();
		let answered = false;
		try {
			const ok = await client.register(heartbeat());
			if (!ok) {
				refused =
					"This computer was removed from your account, or local chats are off. Turn on Run chats here to connect it again.";
				rejected = true;
				report();
			} else {
				answered = true;
				if (refused) {
					refused = null;
					rejected = false;
					report();
				}
			}
		} catch {
			// Offline: the next heartbeat tries again; the turns wait in the cloud.
		}
		registered = answered ? offer : null;
		if (registeringSince === since) registeringSince = null;
		if (answered && offered() !== offer) await register();
	};
	// A runner replaced as it starts (the chats' key was opened) sends none: its
	// older list could land after the next runner's.
	const firstRegister = setTimeout(() => void register(), FIRST_REGISTER_MS);
	// The standing connection (device-hub-client.ts): the server's push, the
	// computer's presence and live reads. While it is up the HTTP heartbeat and
	// the claim poll rest; while it is down they are the fallback. The claim
	// itself is unchanged (identity, per-turn grant, single use, skip-locked).
	const identityPayload = options.identity.split(".")[1];
	const identityBody = (() => {
		try {
			return JSON.parse(
				Buffer.from(identityPayload ?? "", "base64url").toString("utf8"),
			) as { u?: string; d?: string };
		} catch {
			return {};
		}
	})();
	let hubUp = false;
	let downSince = Date.now();
	let pinnedKey: string | null = null;
	const live =
		options.hub?.reads && identityBody.u && identityBody.d
			? new LiveReadService({
					...options.hub.reads,
					// A message the web sealed to this computer is opened with the same keys as the inbox's.
					...(options.hub.inbox ? { sealingKeys: options.hub.inbox.keys } : {}),
					deviceId: identityBody.d,
					account: identityBody.u,
					edgeKey: async () => {
						pinnedKey ??= await client.edgeKey().catch(() => null);
						return pinnedKey;
					},
				})
			: null;
	const offering = () => ({
		running,
		...(options.capabilities ? { capabilities: options.capabilities() } : {}),
		...(options.hub?.publicKey?.()
			? { publicKey: options.hub.publicKey() }
			: {}),
	});
	// One pull at a time: the connect and a push often ask together, and both
	// then fetched and stored the same messages before either ack.
	const pullInbox = oneAtATime(async () => {
		const inbox = options.hub?.inbox;
		if (!inbox || refused || stopped) return;
		try {
			const rows = await client.inbox();
			const done: string[] = [];
			for (const row of rows) {
				const key = inbox
					.keys()
					.find((candidate) => candidate.publicKey === row.recipientKey);
				if (!key) continue;
				try {
					const plaintext = await openSealed(
						key.private,
						fromBase64Url(row.sealed),
						sealedContext(identityBody.d ?? "", row.chatId, row.messageId),
					);
					// Durable first, then the ack: a crash between them redelivers, and
					// the store dedupes by message id.
					await inbox.store({
						rowId: row.id,
						chatId: row.chatId,
						messageId: row.messageId,
						plaintext,
					});
					done.push(row.id);
				} catch {
					// Not opened or not stored: it stays, and expires.
				}
			}
			await client.ackInbox(done);
		} catch (error) {
			refuse(error);
		}
	}, INBOX_PULL_GIVE_UP_MS);
	const hub = options.hub
		? new DeviceHubClient({
				edgeUrl: options.edgeUrl,
				get identity() {
					return identity;
				},
				...(options.hub.socket ? { socket: options.hub.socket } : {}),
				...(options.hub.pingMs ? { pingMs: options.hub.pingMs } : {}),
				...(options.hub.livenessMs
					? { livenessMs: options.hub.livenessMs }
					: {}),
				...(options.hub.presenceMs
					? { presenceMs: options.hub.presenceMs }
					: {}),
				...(options.hub.backoff ? { backoff: options.hub.backoff } : {}),
				...(options.hub.stableMs ? { stableMs: options.hub.stableMs } : {}),
				...(options.hub.random ? { random: options.hub.random } : {}),
				hello: () => ({
					t: "hello" as const,
					...offering(),
					...(options.name ? { name: options.name } : {}),
					...(options.platform ? { platform: options.platform } : {}),
					...(options.version ? { version: options.version } : {}),
				}),
				presence: () => ({ t: "presence" as const, ...offering() }),
				onFrame: (frame: HubToDevice) => {
					if (frame.t === "wake") {
						lastWakeAt = Date.now();
						if (frame.why === "inbox") pullInbox();
						else dispatcher.wake();
					}
					if (frame.t === "req" && live)
						void live.handle(frame, (out: DeviceToHub) => hub?.send(out));
					if (frame.t === "credit") live?.credit(frame.reqId, frame.n);
					if (frame.t === "cancel") live?.cancel(frame.reqId);
				},
				onUp: () => {
					console.log("device hub connected: turns are pushed");
					hubUp = true;
					threadEnds.up();
					schedulePoll();
					// A push sent while the socket was down is not repeated: claim now,
					// and fetch anything sealed that waited.
					dispatcher.wake();
					pullInbox();
				},
				onUnavailable: () => {
					console.log("device hub unavailable: claiming by polling");
				},
				onDown: (code) => {
					console.log(`device hub down (${code ?? "lost"}): polling`);
					hubUp = false;
					downSince = Date.now();
					live?.cancelAll();
					schedulePoll();
				},
			})
		: null;
	tellHub = (chatId, n, ended) =>
		hub?.send({ t: "changed", chatId, n, ...(ended ? { ended } : {}) }) ??
		false;
	let pollTimer: ReturnType<typeof setTimeout> | undefined;
	const pollDelay = () => {
		if (hubUp) return HUB_SAFETY_POLL_MS;
		return fallbackPollDelayMs(
			options.pollMs ?? DEFAULT_POLL_MS,
			Date.now() - downSince,
		);
	};
	const schedulePoll = () => {
		clearTimeout(pollTimer);
		if (stopped) return;
		pollTimer = setTimeout(() => {
			dispatcher.wake();
			schedulePoll();
		}, pollDelay());
		pollTimer.unref?.();
	};
	// Finished writers' worktrees go while nothing runs here (a turn that
	// starts later adds its own back).
	const sweep = () => {
		if (running === 0 && !stopped)
			sweepHelperForks(options.env ? { env: options.env } : {});
	};
	// The computer's own sends (local-first phase 2): the queue starts a chat's
	// messages one turn at a time, in order; the outbox keeps a started send
	// until the server has it (local-send.ts, local-queue.ts).
	const ownSend = options.local?.send;
	/** Turns this process started whose send may still be unregistered. */
	const liveSends = new Set<string>();
	/** Local-only turns running now, by chat: Stop from the window reaches them here (stopLocal). */
	const standaloneTurns = new Map<string, TurnBoxTurnSession>();
	/** Every turn the window started (registered ones too), by chat: the window's Stop stops them here, not at the server. */
	const ownTurns = createLocalTurnRegistry(abortLiveTurn);
	const showRefusal = (refusal: {
		chatId: string;
		turnId: string;
		code: string;
		message: string;
		/** The message the refusal is about, when it is a waiting one: the page takes it off the chat. */
		messageId?: string;
	}) =>
		onLocalProgress?.({
			sessionId: refusal.chatId,
			turnId: refusal.turnId,
			items: [],
			settled: "failed",
			refused: {
				code: refusal.code,
				message: refusal.message,
				...(refusal.messageId ? { messageId: refusal.messageId } : {}),
			},
		});
	// A Super agent's request to another of its project's Super agents: a
	// message into that chat through this queue (agent-replies.ts in the app).
	// Only a Super agent writes through it (its tools and its messages to others).
	// A message into a chat through this queue: "started", "steered" (a released
	// one, for the running turn's next step), "queued" or why not.
	const stopLocal = (chatId: string) => {
		// One command Claude Code left running (its row in the agent panel).
		if (isClaudeCommandId(chatId))
			return claudeBackground?.stop(chatId) === true;
		// A helper's own Stop (its row in the agent panel) stops it and what it started.
		if (helperLink?.stopHelper(chatId)) return true;
		// Stop on a chat stops the helpers it started, however they run.
		helperLink?.stopTree(chatId);
		ownModel?.stopped(chatId);
		return ownTurns.stop(chatId);
	};
	const queueSubmit = async ({
		chatId,
		text,
		modelId,
		newChat,
		released,
	}: {
		chatId: string;
		text: string;
		modelId: string;
		newChat?: { projectId: string; folder: string };
		released?: true;
	}) => {
		const outcome = await submitToQueue(
			{
				chatId,
				text,
				sentBy: "super-agent",
				modelId,
				clientTurnId: crypto.randomUUID(),
				...(newChat ? { newChat } : {}),
			},
			{ released: released === true },
		);
		if (!outcome) return "this computer's queue is not ready";
		if (outcome.started) return "started";
		if (!("queued" in outcome)) return String(outcome.reason);
		return outcome.released ? "steered" : "queued";
	};
	const threadPeers = ownSend?.localOnly?.threadPeers?.(
		queueSubmit,
		(chatId, at) =>
			peerPaidAnswer(at, {
				models: async () => ({
					models: helperModels(),
					askBeforePaid: await askBeforePaid().catch(() => true),
				}),
				items: async () =>
					sessionItemsFromUnknown([
						...(options.local?.helperStore?.items(chatId) ?? []),
					]),
			}),
	);
	const agentMessenger = ownSend?.localOnly?.agentMessenger?.(queueSubmit);
	// The project's Super agent on this computer starts, messages and retries threads through it too.
	ownSend?.localOnly?.ySquaredSender?.(queueSubmit, async (chatId) => {
		const over = ownTurns.ended(chatId);
		if (!stopLocal(chatId)) return "not-here";
		// The next message starts a turn of its own: the stopped one is over first.
		await Promise.race([
			over,
			new Promise((done) => setTimeout(done, STOPPED_TURN_WAIT_MS).unref()),
		]);
		return true;
	});
	const sendMovedRest = options.local?.history?.unsentRest
		? createMovedTurnRest({
				history: options.local.history,
				move: (step) => client.move(step),
			})
		: null;
	const localQueue = ownSend
		? createLocalQueue({
				store: ownSend.outgoing,
				idle: (chatId) => chatSettled(ownSend.chatState(chatId) ?? ""),
				start: (request) => {
					// A Stop that arrives while the send registers still reaches its turn.
					ownTurns.starting(request.chatId);
					return startLocalSend(
						{
							client,
							store: ownSend.store,
							outbox: ownSend.outgoing,
							userId: ownSend.userId,
							lastRoute: ownSend.lastRoute,
							portCache: ownSend.portCache,
							...(ownSend.contentFree
								? { contentFree: ownSend.contentFree }
								: {}),
							// Local-only chats: the turn's session is the computer's own, with
							// nothing registered anywhere (local-send.ts, runsLocalOnly).
							...(ownSend.localOnly
								? {
										localOnly: {
											mode: ownSend.localOnly.mode !== false,
											session: (identity, placement) => {
												const facts = ownSend.localOnly?.facts;
												// A new chat's placement is remembered now: its row is written with the turn's first receipt.
												const side = facts?.(
													identity.session_id,
													placement,
												)?.side;
												const standalone = TurnBoxTurnSession.standalone(
													identity,
													{
														ports: localOnlyPorts({
															userId: ownSend.userId,
															chatId: identity.session_id,
															facts: () =>
																facts?.(identity.session_id, placement) ?? {
																	folder: null,
																	projectId: null,
																	title: null,
																},
															// Move to cloud creates the cloud chat, with this
															// computer's own identity (no server session).
															// A side chat stays beside its Main: it never moves alone.
															...(side
																? {}
																: {
																		move: (
																			step: Parameters<LocalOnlyMove>[0],
																		) => client.move(step),
																	}),
															models: helperModels,
															askBeforePaid,
															...(options.replyRenderers
																? { replyRenderers: options.replyRenderers }
																: {}),
															...(agentMessenger
																? { messageAgent: agentMessenger }
																: {}),
														}),
														canMoveToCloud: !side,
														...(onLocalProgress ? { onLocalProgress } : {}),
														...(options.now ? { now: options.now } : {}),
													},
												);
												standaloneTurns.set(identity.session_id, standalone);
												return standalone;
											},
										},
									}
								: {}),
							run: async (session) => {
								running++;
								report();
								ownTurns.add(session);
								queuedSendsOf(session);
								try {
									await runDeviceTurn(session, turnOptions(), "window");
								} finally {
									ownTurns.remove(session);
									if (standaloneTurns.get(session.turn.session_id) === session)
										standaloneTurns.delete(session.turn.session_id);
									// A turn that moved its chat: its end goes to the cloud now.
									void sendMovedRest?.();
									running--;
									report();
								}
							},
							refused: (refusal) => {
								liveSends.delete(refusal.turnId);
								showRefusal(refusal);
							},
							ended: (chatId, turnId, outcome) => {
								liveSends.delete(turnId);
								// Stopped from another device too: nothing of the agent's own follows.
								if (outcome?.stopped) ownModel?.stopped(chatId);
								void localQueue?.turnEnded(chatId);
								// Commands it left running wake the chat when they end.
								if (!outcome?.stopped) backgroundWake?.watch(chatId);
							},
						},
						request,
					)
						.then((result) => {
							if (result.started) liveSends.add(result.turnId);
							return result;
						})
						.finally(() => ownTurns.startFinished(request.chatId));
				},
				// A chat that runs here alone has no server queue: its Claude Code
				// messages wait here too (local-send.ts, runsLocalOnly).
				runsAlone: (request) =>
					runsLocalOnly(
						{
							store: ownSend.store,
							lastRoute: ownSend.lastRoute,
							...(ownSend.localOnly
								? { localOnly: { mode: ownSend.localOnly.mode !== false } }
								: {}),
						},
						request,
					),
				dropped: (entry, reason) =>
					showRefusal({
						chatId: entry.chatId,
						turnId: entry.clientTurnId,
						code: "refused",
						messageId: entry.messageId,
						message:
							reason === "moved-to-cloud"
								? "This chat moved to the cloud before this message started. Send it again."
								: "This message could not start on this computer. Send it again.",
					}),
			})
		: null;
	// An agent's change of its own model, for the chats this computer keeps.
	const helperStore = options.local?.helperStore;
	const ownModel: LocalOwnModel | null =
		ownSend && localQueue && helperStore
			? createLocalOwnModel({
					models: helperModels,
					askBeforePaid,
					items: helperStore.items,
					helpers: helperStore.storage,
					queue: ownSend.outgoing,
					submit: (request) => localQueue.submit(request),
					drop: (chatId, messageId) => localQueue.taken(chatId, messageId),
					...(ownSend.noteModel ? { noteModel: ownSend.noteModel } : {}),
					...(options.now ? { now: options.now } : {}),
				})
			: null;
	/** Every message into a chat here goes this way, so it runs on the model the chat is on. */
	const submitToQueue = (request: LocalSendRequest, how?: LocalSubmitOptions) =>
		localQueue?.submit(ownModel?.applied(request) ?? request, how);
	// Background commands a turn here left running: their exit wakes the chat
	// (the server's watcher holds no record of a chat on this computer).
	const openBackground = ownSend?.openBackground;
	// The ones Claude Code runs itself live in its own process, kept here after the turn.
	const claudeBackground =
		ownSend && localQueue && openBackground
			? createLocalClaudeBackground({
					end: stopClaudeCli,
					...(options.claudeBackgroundFile
						? { stateFile: options.claudeBackgroundFile }
						: {}),
					closed: (chatId, exit) => {
						ownSend.closeBackground?.(chatId, [exit]);
						notice?.changed(chatId);
					},
					onPark: (chatId) => backgroundWake?.watch(chatId),
					...(options.onClaudePids ? { onPids: options.onClaudePids } : {}),
				})
			: null;
	const claudeKept = claudeBackground
		? createKeptClaudes({
				background: claudeBackground,
				end: stopClaudeCli,
				...(options.lowMemory ? { lowMemory: options.lowMemory } : {}),
				gone: (chatId) => ownSend?.wakes?.live(chatId) === false,
				...(options.claudeIdleMs ? { idleMs: options.claudeIdleMs } : {}),
			})
		: null;
	const backgroundWake =
		ownSend && localQueue && openBackground
			? createLocalBackgroundWake({
					open: (chatId) =>
						helperLink?.isHelper(chatId)
							? openHelperCommands(chatId)
							: openBackground(chatId, [
									...(claudeBackground
										?.running(chatId)
										.map((task) => task.commandId) ?? []),
									...(claudeBackground?.untold(chatId) ?? []),
								]),
					idle: (chatId) =>
						helperLink?.isHelper(chatId)
							? helperLink.waiting().includes(chatId)
							: chatSettled(ownSend.chatState(chatId) ?? ""),
					observe: async ({ chatId, folder, ids }) => {
						const own = ids.filter((id) => !isClaudeCommandId(id));
						const seen = own.length
							? await observeBackgroundCommands({
									machines: localWorkspaceMachines({ env: options.env }),
									vm: localWorkspaceId(folder),
									cwd: folder,
									sessionId: chatId,
									ids: own,
									claim: true,
								})
							: [];
						const ended = claudeBackground?.take(chatId) ?? [];
						return [
							...seen,
							...ended.map((exit) => ({ ...exit, fresh: true })),
						];
					},
					...(ownSend.closeBackground
						? { close: ownSend.closeBackground }
						: {}),
					wake: wakeChat,
				})
			: null;
	/** A helper's commands run beside its chat's: in that chat's folder. */
	const openHelperCommands = (helperId: string) => {
		const helper = helperStore?.storage.get(helperId);
		const folder =
			helperStore?.facts(helperId).folder ??
			(helper ? helperStore?.facts(helper.rootId).folder : null);
		const ids = waits?.openCommands(helperId) ?? [];
		return folder && helper?.listedModelId && ids.length
			? { ids, folder, modelId: helper.listedModelId }
			: null;
	};
	// What the chats here asked to be woken for, kept in the app's store.
	const wakeStore = ownSend?.wakes;
	const chatWakes =
		wakeStore && localQueue
			? createLocalChatWakes({
					store: wakeStore,
					route: (chatId) =>
						helperStore?.storage.get(chatId)?.listedModelId ??
						wakeStore.route(chatId),
					live: wakeStore.live,
					submit: wakeChat,
					rootOf: (chatId) => helperLink?.rootOf(chatId) ?? null,
					commandWakes: (rootId) =>
						waits?.commandWakes(rootId) ?? { running: 0, today: 0 },
					changed: (chatId) => notice?.changed(chatId),
					...(options.now ? { now: options.now } : {}),
				})
			: null;
	// Helpers of chats whose content stays on this computer (docs/local-helpers.md):
	// a helper's turn runs here like a local-only turn of its own chat, and its
	// report comes back to the lead as a message. Nothing about it reaches the server.
	const stopHelperCommand = async (helperId: string, commandId: string) => {
		const open = openHelperCommands(helperId);
		if (!open?.ids.includes(commandId)) return false;
		await stopBackgroundCommand(
			localWorkspaceMachines({ env: options.env }),
			localWorkspaceId(open.folder),
			helperId,
			commandId,
		);
		// Nobody is woken by it: its card is closed here.
		ownSend?.closeBackground?.(helperId, [
			{
				id: commandId,
				label: "",
				startedAt: 0,
				endedAt: (options.now ?? Date.now)(),
				exitCode: STOPPED_COMMAND_STATUS,
				outputPath: "",
				lastLines: "",
			},
		]);
		return true;
	};
	const waits: ReturnType<typeof createLocalHelperWaits> | null =
		helperStore && chatWakes
			? createLocalHelperWaits({
					storage: helperStore.storage,
					items: helperStore.items,
					wakes: chatWakes,
					unread: (helperId) => helperLink?.hasUnreadWake(helperId) ?? false,
					stopCommand: (helperId, commandId) =>
						void stopHelperCommand(helperId, commandId).catch(() => undefined),
					...(options.now ? { now: options.now } : {}),
				})
			: null;
	if (helperStore && ownSend && localQueue) {
		const store = helperStore;
		helperLink = createLocalHelpers({
			userId: ownSend.userId,
			storage: store.storage,
			items: store.items,
			messages: store.messages,
			facts: store.facts,
			run: async (session) => {
				running++;
				report();
				ownTurns.add(session);
				keepWakesOf(session);
				session.localOwnModel = ownModel;
				try {
					// A helper's report is its turn's end: it waits for what it started.
					const {
						claudeBackground: _left,
						claudeKept: _kept,
						...helperOptions
					} = turnOptions();
					await runDeviceTurn(session, helperOptions, "window");
				} finally {
					ownTurns.remove(session);
					// Commands it waits for wake it when they end.
					backgroundWake?.watch(session.turn.session_id);
					running--;
					report();
				}
			},
			...(waits ? { waits } : {}),
			submitLead: async (request) => submitToQueue(request),
			stopChat: (chatId) => ownTurns.stop(chatId),
			models: helperModels,
			askBeforePaid,
			...(onLocalProgress ? { onLocalProgress } : {}),
			...(options.now ? { now: options.now } : {}),
		});
		// A helper whose turn the last launch was running is interrupted, never restarted.
		helperLink.markInterrupted();
		// A report the last launch stored but no lead took is delivered now.
		helperLink.recoverReports();
	}
	let resuming = false;
	const resumeSends = () => {
		if (!ownSend || resuming || refused || stopped) return;
		resuming = true;
		void sendMovedRest?.();
		void resumeOutbox({
			client,
			store: ownSend.store,
			outbox: ownSend.outgoing,
			live: liveSends,
			refused: showRefusal,
		})
			// A turn the app was killed in: its server side is finalized as cancelled.
			.then(() =>
				settleInterrupted({
					client,
					outbox: ownSend.outgoing,
					live: liveSends,
				}),
			)
			.catch(() => undefined)
			.finally(() => {
				resuming = false;
			});
	};
	const timers = [
		...(localQueue
			? [
					setInterval(
						() => void localQueue.pump().catch(() => undefined),
						2_000,
					),
					setInterval(resumeSends, 15_000),
				]
			: []),
		// The HTTP heartbeat is the fallback: it rests while the hub has presence.
		setInterval(() => {
			if (!hubUp) void register();
		}, options.registerMs ?? REGISTER_EVERY_MS),
		setInterval(sweep, SWEEP_EVERY_MS),
	];
	for (const timer of timers) timer.unref?.();
	schedulePoll();
	hub?.start();
	dispatcher.wake();
	report();
	// What a restart left: unregistered sends are registered, waiting ones start.
	resumeSends();
	claudeBackground?.recover();
	if (claudeKept)
		void removeLeftWorktrees(options.env ?? process.env).catch(() => undefined);
	chatWakes?.start();
	for (const helperId of helperLink?.waiting() ?? [])
		backgroundWake?.watch(helperId);
	// A command left running by the last launch still wakes its chat.
	for (const chatId of wakeStore?.recentChats() ?? [])
		backgroundWake?.watch(chatId);
	void localQueue?.pump().catch(() => undefined);
	return {
		/**
		 * A send from this app's own window (local-first phase 2): the turn starts
		 * here at once and the same send is registered with the server in parallel
		 * (local-send.ts). Absent without the local store; a declined send (the
		 * local copy is not whole, a turn is running, ...) is sent the server's way.
		 */
		startLocal: localQueue
			? (request: LocalSendRequest) => {
					if (refused || stopped)
						return Promise.resolve({
							started: false as const,
							reason: "off" as const,
						});
					// Behind a running turn (or waiting messages) it is queued here, in order.
					return localQueue.submit(ownModel?.applied(request) ?? request);
				}
			: undefined /** Claims at once (a send from this app), instead of at the next poll. */,
		/**
		 * Stop from this app's window for a chat whose turn runs here alone
		 * (no server holds it, so the server's Stop cannot reach it). True when
		 * a local-only turn of the chat was running and has been told to stop.
		 */
		/** One step of a move to the server, with this computer's identity (Move to computer, local-only chats). */
		moveStep: (request: DeviceMoveRequest) => client.move(request),
		stopLocal,
		/**
		 * The person types in a chat here: its Claude Code starts now and waits
		 * (true when one started). Null: the chat was put away, and none waits.
		 */
		readyClaude: async (
			chatId: string,
			picked: {
				readonly modelId: string;
				readonly variant?: string;
				/** A new chat's folder: it has sent nothing yet. */
				readonly newIn?: string;
			} | null,
		) => {
			if (!claudeKept) return false;
			if (!picked) {
				claudeKept.end(chatId);
				return false;
			}
			const route = parseLocalRouteId(picked.modelId);
			if (stopped || route?.provider !== "claude-code") return false;
			const state = ownSend?.chatState(chatId) ?? null;
			const newIn =
				state === null &&
				picked.newIn &&
				options.allowed(picked.newIn) &&
				!options.worksInPlace?.(picked.newIn)
					? picked.newIn
					: undefined;
			if (!newIn && !chatSettled(state ?? "")) return false;
			const reasoning = apiReasoningEffort(picked.variant);
			return startClaudeAhead(
				chatId,
				{ model: route.modelId, ...(reasoning ? { reasoning } : {}) },
				{
					allowed: options.allowed,
					...(options.env ? { env: options.env } : {}),
					...(claudeBackground ? { background: claudeBackground } : {}),
					kept: claudeKept,
					...(options.local?.chatBranch
						? { chatBranch: options.local.chatBranch }
						: {}),
					...(newIn ? { newIn } : {}),
				},
			).catch(() => false);
		},
		/** What a chat here waits for; `cancel` (a wake's or its command's id) ends that one first. */
		wakes: async (chatId: string, cancel?: string): Promise<WakeLineView[]> => {
			const helperCommand = waits
				?.shownBelow(chatId)
				.find((shown) => shown.id === cancel);
			if (helperCommand) {
				await stopHelperCommand(
					helperCommand.helperId as string,
					helperCommand.id,
				);
			} else if (cancel && !chatWakes?.cancel(chatId, cancel)) {
				const open = openBackground?.(chatId);
				if (open?.ids.includes(cancel)) {
					await stopBackgroundCommand(
						localWorkspaceMachines({ env: options.env }),
						localWorkspaceId(open.folder),
						chatId,
						cancel,
					);
					backgroundWake?.watch(chatId);
				}
			}
			// A helper that has nothing left to wait for finishes now.
			if (cancel) helperLink?.releaseStranded();
			return [
				...(chatWakes?.waiting(chatId) ?? []),
				...(waits?.shownBelow(chatId) ?? []),
			];
		},
		/** Send now, Edit and Remove on a message waiting here; false when it no longer waits (or nothing is queued here). */
		changeQueued: (change: QueuedChange) => {
			if (!localQueue || !ownSend) return false;
			const { chatId, messageId } = change;
			if (change.act === "send")
				return localQueue.release(chatId, messageId, change.text);
			if (change.act === "edit")
				return localQueue.edit(chatId, messageId, change.text ?? "");
			localQueue.taken(chatId, messageId);
			return true;
		},
		/** This same computer's renewed identity: the turns running here and the queue go on. */
		renewIdentity: (next: string) => {
			identity = next;
		},
		wake: () => {
			lastWakeAt = Date.now();
			dispatcher.wake();
		},
		/** Heartbeats now (a key or folder changed), so the web list is current. */
		refresh: () => {
			// The hub skips a list equal to the last one it wrote, so a change since
			// the last HTTP heartbeat goes that way too.
			const sent = hub?.sendPresence() === true;
			if (!sent || offered() !== registered) void register();
		},
		/** Whether the standing connection is up (tests, diagnostics). */
		hubConnected: () => hubUp,
		hub,
		async stop() {
			stopped = true;
			// First: this runner may have only a moment left.
			claudeKept?.endAll();
			claudeBackground?.stopAll();
			clearTimeout(pollTimer);
			clearTimeout(firstRegister);
			notice?.stop();
			await hub?.stop();
			for (const timer of timers) clearInterval(timer);
			helperLink?.close();
			backgroundWake?.stop();
			chatWakes?.stop();
			await dispatcher.drain();
			report();
		},
	};
}
