import cluster from "node:cluster";
import webEntry from "./server";
import { Client } from "pg";
import { processDatabaseConnectionOptions } from "./server/adapters/database";
import { listenForQueuedTurns } from "./server/adapters/turn-queue-wake";
import { signalTurnQueued } from "./server/edge/turn-queue-signal";
import { wakeUserHub } from "./server/adapters/user-hub-wake";
import { startOrigin } from "./server/node/origin";
import { startUserHubListener } from "./server/node/user-hub-listener";
import {
	connectionBudgetWarning,
	DEFAULT_CONNECTION_BUDGET,
	hubWakeMessage,
	listenForHubWakes,
	parseWebProcesses,
	startWebCluster,
} from "./server/node/web-cluster";

/**
 * Server entry of the Node build (YTIMESY_TARGET=node, vite.config.ts): the
 * web app's own entry unchanged, plus `startNodeOrigin`, which `.output/server/index.mjs`
 * calls. The origin lives in this bundle so its request-scoped state is the
 * app's own.
 */
export default webEntry;

const positive = (value: string | undefined, fallback: number) => {
	const n = Number(value);
	return Number.isInteger(n) && n > 0 ? n : fallback;
};

/**
 * One process (YTIMESY_WEB_PROCESSES unset or 1) serves the port itself, as
 * ever. With N above 1 this same entry runs as a cluster: the primary only
 * supervises and listens for the user hub's Postgres notifications (one
 * connection), and each of the N workers is the origin above, sharing the
 * port through Node's cluster (docs/aws-origin-runbook.md).
 */
export async function startNodeOrigin(env: Record<string, string | undefined>) {
	const processes = parseWebProcesses(env.YTIMESY_WEB_PROCESSES);
	const hubOn = Boolean(env.YTIMESY_USER_HUB_USERS?.trim() && env.DATABASE_URL);
	if (cluster.isWorker) return startWorker(env, hubOn);

	const warning = connectionBudgetWarning(
		{
			processes,
			poolPerProcess: positive(env.DATABASE_POOL_MAX, 2),
			instances: positive(env.YTIMESY_ORIGIN_INSTANCES, 2),
			listenersPerInstance: hubOn ? 1 : 0,
		},
		positive(env.YTIMESY_DB_CONNECTION_BUDGET, DEFAULT_CONNECTION_BUDGET),
	);
	if (warning) console.warn(warning);

	if (processes === 1) return startSingle(env, hubOn);

	const workers = startWebCluster({
		workers: processes,
		// A worker that ignores the stop is killed after the shutdown grace (systemd waits 30 s).
		killAfterMs: positive(env.YTIMESY_SHUTDOWN_GRACE_MS, 10_000) + 5_000,
		onCrashLoop: () => process.exit(1),
	});
	console.info("ytimesy web workers started", { processes });
	// The primary alone listens: one connection however many workers, and a
	// notification reaches every worker over IPC (a worker holds the sockets
	// of its own users). While a worker restarts or the listener reconnects
	// the tabs' 3 s / 15 s poll covers the gap.
	const listener = hubOn
		? startUserHubListener({
				connect: () => new Client(processDatabaseConnectionOptions()),
				onWake: (userId) => workers.broadcast(hubWakeMessage(userId)),
			})
		: null;
	return {
		port: Number(env.PORT ?? 3000),
		async close() {
			await listener?.stop();
			await workers.drain();
		},
	};
}

async function startWorker(
	env: Record<string, string | undefined>,
	hubOn: boolean,
) {
	// Slot 0 alone takes part in the minute cron election (one timer per instance).
	const slot = env.YTIMESY_WEB_WORKER;
	const origin = await startOrigin({
		env:
			slot === undefined || slot === "0"
				? env
				: { ...env, YTIMESY_ORIGIN_CRON: "0" },
		webFetch: webFetch(),
	});
	if (hubOn) listenForHubWakes(wakeUserHub);
	return origin;
}

async function startSingle(
	env: Record<string, string | undefined>,
	hubOn: boolean,
) {
	const origin = await startOrigin({ env, webFetch: webFetch() });
	// A box's waiting claim answers the moment a turn is queued (a Postgres
	// notification from the api_turn insert) instead of at its next 2 s look.
	// One more session connection, only where boxes run and one process serves.
	const stopClaimWake =
		env.YTIMESY_BOX_TURN_USERS?.trim() && env.DATABASE_URL
			? listenForQueuedTurns(signalTurnQueued)
			: null;
	// A tab's hub socket hears a turn's change at once (a Postgres notification
	// wakes it) instead of at its next 3 s poll. Only where the hub is on.
	const listener = hubOn
		? startUserHubListener({
				connect: () => new Client(processDatabaseConnectionOptions()),
				onWake: wakeUserHub,
			})
		: null;
	if (!listener && !stopClaimWake) return origin;
	return {
		...origin,
		async close() {
			await listener?.stop();
			await stopClaimWake?.();
			await origin.close();
		},
	};
}

const webFetch = () => (request: Request) =>
	(webEntry.fetch as (request: Request) => Promise<Response>)(request);
