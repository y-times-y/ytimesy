import { hostname } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { TURN_BOX_CLAIM_WAIT_MS } from "#/domain/turn-box-protocol";
import { configuredTurnExecutor } from "#/domain/turn-executor";
import { turnBoxCapacity } from "../../domain/turn-box-capacity";
import type { GuestExec } from "../claude-box-tools/identity-machines";
import { provideCodeModeWasmModule } from "../services/code-mode-sandbox";
import { keepCatalogInProcessOnly } from "../services/codex-catalog-home";
import { registerRemoteCommandReceipts } from "../services/remote-command-receipts";
import type { WorkspaceMachines } from "../services/workspace-machines";
import type { runApiTurn } from "./api-turn";
import { boxIsLeaving } from "./box-leaving";
import { assertTurnBoxHoldsNoSecrets } from "./box-secrets-guard";
import {
	edgeTurnDeps,
	loadTurnHistory,
	runBoxTurn,
	turnFromSession,
} from "./box-turn-loop";
import {
	TurnBoxEdgeClient,
	TurnBoxIdentityRejected,
	type TurnBoxTurnSession,
} from "./turn-box-client";
import { parseEdgeUrls } from "./turn-box-endpoints";
import { boxCommandReceipts, boxTurnPorts } from "./turn-box-ports";
import {
	type BoxWorkspaceMachines,
	boxWorkspaceMachines,
	turnBoxVmEdgeClient,
} from "./turn-box-vm-machines";
import { boxTurnWorkspace } from "./turn-box-workspace";
import { TurnDispatcher } from "./turn-dispatcher";

/**
 * A turn runner box (docs/turn-runner-boxes.md): runs the model loop of the
 * turns routed to it, one process step after another, with the chat's
 * Durable Object only coordinating. It is a thin client of the edge: it
 * claims through the edge's claim endpoint, and `runApiTurn` gets
 * `boxTurnPorts` (turn-box-ports.ts), so every read and write goes through
 * the edge's lease-checked API. The box holds no database URL, provider key
 * or vault key, and refuses to start when its environment holds one
 * (box-secrets-guard.ts). Progress is saved by the edge after every model
 * call and tool result (checkpoints), so a turn whose box dies resumes on
 * another: the edge's lease sweep requeues it (requeueInterruptedBoxTurns).
 */

// Within the edge's 45 s liveness window twice over (turn-runner-boxes.ts).
const REGISTER_EVERY_MS = 20_000;
const DEFAULT_POLL_MS = 5_000;

/** Set by scripts/build-turn-box.ts: run_code's QuickJS WebAssembly, base64. */
declare const __TURN_BOX_QUICKJS_WASM__: string | undefined;

export {
	edgeTurnDeps,
	MAX_BOX_STEP_RETRIES,
	runBoxTurn,
	turnFromSession,
} from "./box-turn-loop";

/**
 * The turn's workspace machines on a real box: `boxWorkspaceMachines` over
 * the edge's `vm/*` endpoints with THIS turn's grant (read per call, it is
 * renewed) and the turn's scoped Freestyle identity for guest calls. One
 * `vm/ensure` per turn happens on first use (again after five minutes); tool calls go straight to the VM.
 */
export function edgeWorkspaceMachines(input: {
	readonly edgeUrl: string;
	readonly session: TurnBoxTurnSession;
	readonly fetch?: typeof fetch;
	readonly guest?: (grant: {
		readonly vm: string;
		readonly token: string;
		readonly linuxUser: string;
	}) => GuestExec;
}): BoxWorkspaceMachines {
	const guest =
		input.guest ??
		((grant) => {
			let exec: GuestExec | undefined;
			return async (options) => {
				exec ??= (await import("./turn-box-vm-guest")).freestyleScopedGuest(
					grant,
				);
				return exec(options);
			};
		});
	return boxWorkspaceMachines({
		edge: turnBoxVmEdgeClient({
			baseUrl: input.edgeUrl.replace(/\/$/, ""),
			grant: () => input.session.grant,
			...(input.fetch ? { fetch: input.fetch } : {}),
		}),
		guest,
	});
}

export type TurnRunnerBoxOptions = {
	/**
	 * Tests only: machines shared by every turn. A real box leaves this unset
	 * and gets `edgeWorkspaceMachines` per turn (its own grant; no Freestyle
	 * account key anywhere).
	 */
	readonly machines?: WorkspaceMachines;
	readonly machinesFor?: (
		session: TurnBoxTurnSession,
	) => WorkspaceMachines & { readonly release?: () => Promise<void> };
	readonly fetch?: typeof fetch;
	readonly env?: Readonly<Record<string, string | undefined>>;
	readonly client?: TurnBoxEdgeClient;
	readonly run?: typeof runApiTurn;
	readonly signalHandlers?: boolean;
	/** Called when the edge rejects the box's identity (expired or unknown). */
	readonly onIdentityRejected?: () => void;
	/**
	 * Called once a box on an old program has finished its turns: it exits
	 * and its service starts it again on the published one (default).
	 */
	readonly onUpgradeReady?: () => void;
	/** Whether AWS is removing this box; read from its metadata on EC2 (default). */
	readonly isLeaving?: () => Promise<boolean>;
};

/** How often a box finishing its turns for an upgrade looks whether it is done. */
const UPGRADE_CHECK_MS = 5_000;
/** How often a box asks whether its group is letting it go. */
const LEAVING_CHECK_MS = 10_000;
/** How often a box logs its load: the group grows and shrinks on it (infra/turn-box/scaling.py). */
const LOAD_LOG_MS = 60_000;

export async function runTurnRunnerBox(options: TurnRunnerBoxOptions = {}) {
	const env = options.env ?? process.env;
	// A box with secrets in its environment must fail loudly, before anything else.
	assertTurnBoxHoldsNoSecrets(env);
	keepCatalogInProcessOnly();
	// Boxes serve a deployment whose turns run in Durable Objects; routing a
	// turn here is decided when it is queued (chooseTurnExecutor).
	if (
		configuredTurnExecutor(env.YTIMESY_MODEL_EXECUTION_TARGET) !==
		"durable-object"
	)
		throw new Error(
			"A turn runner box serves a deployment that runs turns in Durable Objects.",
		);
	const edgeUrl = env.YTIMESY_EDGE_URL;
	const identity = env.YTIMESY_BOX_IDENTITY;
	if (!options.client && (!edgeUrl || !identity))
		throw new Error(
			"A turn runner box needs YTIMESY_EDGE_URL and YTIMESY_BOX_IDENTITY (its only credential).",
		);
	const client =
		options.client ??
		new TurnBoxEdgeClient({
			edgeUrl: edgeUrl as string,
			identity: identity as string,
			// Origin addresses first (the edge hands out the current list at
			// register); the public Worker is always the fallback.
			originUrls: parseEdgeUrls(env.YTIMESY_ORIGIN_URLS),
			// Register and claim travel over the box's own socket.
			link: true,
		});
	const id = env.YTIMESY_TURN_BOX_ID || hostname();
	const capacity = turnBoxCapacity(env.YTIMESY_TURN_BOX_CAPACITY);
	const pollMs = Math.max(
		1_000,
		Number(env.YTIMESY_TURN_BOX_POLL_MS ?? DEFAULT_POLL_MS) || DEFAULT_POLL_MS,
	);
	let running = 0;
	let revoked = false;
	/**
	 * A newer program is published: no new turns; once those running have
	 * finished, the box restarts on it. Deploys never cut a running turn.
	 */
	let upgrading = false;
	/**
	 * The group is removing this box: no new turns, and those running finish.
	 * It stays up without work rather than exit, because its service would
	 * start it again and it would claim.
	 */
	let leaving = false;
	let claiming = 0;
	const dispatcher = new TurnDispatcher({
		concurrency: capacity,
		// Claimed through the edge (identity + nonce), never from a database.
		// A long poll: the edge holds an empty claim open (TURN_BOX_CLAIM_WAIT_MS),
		// so an idle box costs one Worker request per wait, not per poll.
		claim: async () => {
			if (revoked || upgrading || leaving) return null;
			claiming++;
			try {
				const claimed = await client.claim(undefined, TURN_BOX_CLAIM_WAIT_MS);
				// Counted from the claim on, so an upgrade never exits between
				// a claim and its run.
				if (claimed) running++;
				return claimed;
			} finally {
				claiming--;
			}
		},
		run: async (session) => {
			const machines =
				options.machinesFor?.(session) ??
				options.machines ??
				edgeWorkspaceMachines({
					edgeUrl: edgeUrl as string,
					session,
					...(options.fetch ? { fetch: options.fetch } : {}),
				});
			// The box's ports, with the workspace the edge's vm/ensure prepares,
			// asked for as soon as the turn knows its chat.
			const workspace = boxTurnWorkspace(machines, (timing) => {
				console.info(
					"box-workspace-checkout-note",
					JSON.stringify({
						turn: session.turn.id,
						...timing,
					}),
				);
			});
			const ports = Object.assign(
				{ ...boxTurnPorts(session) },
				{
					deferredApiTurnWorkspace: workspace.workspace,
					warmWorkspace: workspace.warm,
				},
			);
			let settled = false;
			let stage: "load" | "run" = "load";
			// The chat's tool receipts are the edge's while this box runs it.
			const unregister = registerRemoteCommandReceipts(
				session.turn.session_id,
				boxCommandReceipts((op, args) =>
					session.port("commandReceipt", { op, ...args } as never),
				),
			);
			try {
				await session.openSocket();
				const history = await loadTurnHistory(session);
				stage = "run";
				const outcome = await runBoxTurn(
					machines,
					turnFromSession(session, history),
					edgeTurnDeps(session, ports, options.run),
				);
				settled =
					outcome === "completed" ||
					outcome === "failed" ||
					outcome === "cancelled";
				if (!settled)
					console.warn("A box let go of a turn it did not finish.", {
						turnId: session.turn.id,
						outcome,
					});
			} catch (error) {
				// The queue's own log line says what failed, not whose turn it was.
				console.warn("A box let go of a turn it did not finish.", {
					turnId: session.turn.id,
					stage,
					cause: error instanceof Error ? error.name : typeof error,
				});
				throw error;
			} finally {
				unregister();
				await ports.flush().catch(() => undefined);
				// finalize and a reported Stop delete the turn's VM identity at the
				// edge; any other end (an error, a lost lease) asks it to now.
				if (!settled && "release" in machines)
					await (machines as BoxWorkspaceMachines)
						.release()
						.catch(() => undefined);
				running--;
			}
		},
		// What failed, so a box's own log says why (never a value: messages and
		// the first frames of the stack; the box holds no secret to leak).
		onError: (error: unknown) =>
			console.warn(
				"A box turn ended with an error; the queue is checked again.",
				{
					name: error instanceof Error ? error.name : typeof error,
					message:
						error instanceof Error
							? error.message.slice(0, 500)
							: String(error).slice(0, 500),
					stack:
						error instanceof Error
							? (error.stack ?? "").split("\n").slice(1, 9).join(" | ")
							: undefined,
				},
			),
	});
	const isLeaving =
		options.isLeaving ??
		(id.startsWith("i-") ? () => boxIsLeaving() : async () => false);
	const checkLeaving = async () => {
		if (leaving || !(await isLeaving()) || leaving) return;
		leaving = true;
		console.info("AWS is removing this box; finishing its turns first.", {
			running,
		});
	};
	const register = async () => {
		// A box on its way out is no room: its row goes stale and turns go elsewhere.
		if (leaving) return;
		try {
			if (
				!(await client.register({
					capacity,
					running,
					version: env.YTIMESY_BUILD_ID,
				}))
			) {
				revoked = true;
				console.error("This turn runner box was revoked; no new turns.");
			}
			const latest = client.latestVersion;
			// Until the edge approves, an old-program box keeps claiming: the
			// edge lets one box at a time leave, so a deploy never takes every
			// claimer away together. It stays approved once it started draining.
			if (
				!upgrading &&
				latest &&
				env.YTIMESY_BUILD_ID &&
				latest !== env.YTIMESY_BUILD_ID &&
				client.restartApproved !== false
			) {
				upgrading = true;
				console.info(
					"A newer box program is published; finishing turns first.",
					{
						running: env.YTIMESY_BUILD_ID,
						latest,
					},
				);
			}
		} catch (error) {
			console.warn(
				error instanceof TurnBoxIdentityRejected
					? error.message
					: "Box registration deferred.",
			);
			// An EC2 box's service starts by enrolling for a fresh identity
			// (infra/turn-box/start.mjs): leaving is how it gets one.
			if (error instanceof TurnBoxIdentityRejected)
				(
					options.onIdentityRejected ??
					(env.YTIMESY_BOX_EXIT_ON_REJECTED === "1"
						? () => process.exit(1)
						: () => undefined)
				)();
		}
	};
	// Asked before the first claim too: a box that crashed while leaving stays out.
	await checkLeaving();
	await register();
	let upgraded = false;
	const timers = [
		setInterval(() => void register(), REGISTER_EVERY_MS),
		setInterval(() => void checkLeaving(), LEAVING_CHECK_MS),
		setInterval(() => {
			// One line of JSON: a metric filter reads the number.
			if (!leaving)
				console.info(
					JSON.stringify({
						event: "turn_box.load",
						busyPercent: Math.round((running / capacity) * 100),
						running,
						capacity,
					}),
				);
		}, LOAD_LOG_MS),
		setInterval(() => {
			if (!upgrading || leaving || upgraded || running > 0 || claiming > 0)
				return;
			upgraded = true;
			console.info("Box turns finished; restarting on the new program.");
			(options.onUpgradeReady ?? (() => process.exit(0)))();
		}, UPGRADE_CHECK_MS),
		// Polling the edge costs a Worker request per claim: no database
		// LISTEN/NOTIFY wake exists for a box.
		setInterval(() => dispatcher.wake(), pollMs),
	];
	for (const timer of timers) timer.unref();
	dispatcher.wake();
	console.info("ytimesy turn runner box is running.", { id, capacity });
	let stopping = false;
	const stop = async () => {
		if (stopping) return;
		stopping = true;
		// No new claims; the turns running finish (or are taken over by another
		// box once their lease lapses). Registration simply stops renewing.
		for (const timer of timers) clearInterval(timer);
		await dispatcher.drain();
		process.exit(0);
	};
	if (options.signalHandlers !== false) {
		process.on("SIGINT", () => void stop());
		process.on("SIGTERM", () => void stop());
	}
	return { stop, dispatcher };
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
	// run_code's sandbox: its WebAssembly is inside the program
	// (scripts/build-turn-box.ts); the box has no node_modules to read it from.
	if (typeof __TURN_BOX_QUICKJS_WASM__ === "string") {
		const bytes = Buffer.from(__TURN_BOX_QUICKJS_WASM__, "base64");
		provideCodeModeWasmModule(() => WebAssembly.compile(bytes));
	}
	await runTurnRunnerBox();
	// The runner's own timers are unref'd (so tests and embedders can exit);
	// as the box's process this one keeps it alive, and logs its memory so a
	// box's capacity can be sized from what turns really use.
	setInterval(() => {
		const { rss, heapUsed } = process.memoryUsage();
		console.info("turn box memory", {
			rssMb: Math.round(rss / 1_048_576),
			heapMb: Math.round(heapUsed / 1_048_576),
		});
	}, 300_000);
}
