import type { Pool } from "pg";
import { backgroundJob } from "../../domain/background-job";
import { TurnBoxReplayGuard } from "../../domain/turn-box-grant";
import { withBackgroundJobDispatcher } from "../adapters/background-job-dispatch";
import { insertJob } from "../adapters/background-job-store";
import { openDatabaseScopeOnPool } from "../adapters/database-scope";
import type { ClaudeCodeEdgeHost } from "../edge/claude-code-routes";
import type { TurnBoxHost, TurnBoxScope } from "../edge/turn-box-host";
import { DeferredSocket } from "./deferred-socket";
import type { EdgeDoClient } from "./edge-do-client";
import { forwardToEdge } from "./forward";

/** Marks the response that tells the server to complete a WebSocket upgrade. */
export const UPGRADE_HEADER = "x-origin-upgrade";

/** The sockets a route accepted, by the response that says so (the server completes their upgrades). */
export const pendingUpgrades = new WeakMap<Response, DeferredSocket>();

type Record_ = Record<string, unknown>;

/**
 * The Node origin as the box API's host (turn-box-host.ts): the process pool
 * instead of Hyperdrive (a request's scope shares the pool's connections; a
 * socket's scope is its own, closed with it, but never ends the pool),
 * signed calls to the Worker for the chat's object, and `ws` sockets.
 */
export function originTurnBoxHost(options: {
	readonly env: Record_;
	readonly pool: Pool;
	readonly edge: EdgeDoClient;
	readonly replay?: TurnBoxReplayGuard;
}): TurnBoxHost {
	const { pool, edge } = options;
	const dispatch = async (job: Parameters<typeof backgroundJob.parse>[0]) => {
		const parsed = backgroundJob.parse(job);
		const { created } = await insertJob(parsed);
		// The Worker runs it; if this call is lost the cron runs it a minute later.
		if (created)
			void edge.runJobs(parsed.id).catch(() => {
				console.warn("Background job start failed; the cron retries it.", {
					kind: parsed.kind,
				});
			});
	};
	const scoped =
		(opened: ReturnType<typeof openDatabaseScopeOnPool>): TurnBoxScope =>
		(run) =>
			opened.run(() => withBackgroundJobDispatcher(dispatch, run));
	return {
		config: options.env,
		replay: options.replay ?? new TurnBoxReplayGuard(),
		requestScope: () => async (run) => {
			const opened = openDatabaseScopeOnPool(pool);
			try {
				return await scoped(opened)(run);
			} finally {
				await opened.close();
			}
		},
		socketScope: () => {
			const opened = openDatabaseScopeOnPool(pool);
			return { scope: scoped(opened), close: () => opened.close() };
		},
		// The origin has no user-hub binding; admission reads Postgres.
		vmEnv: {} as never,
		admit: () => edge.admit().then(() => undefined),
		claudePlacement: (turn, candidate) =>
			edge.claudeRunnerPlacement(turn, candidate),
		noteChat: (turn, turnStatus, items) =>
			edge.noteBoxTurn(turn, turnStatus, items),
		socketPair: () => {
			const server = new DeferredSocket();
			return { client: server, server };
		},
		upgraded: (client) => {
			const response = new Response(null, {
				status: 200,
				headers: { [UPGRADE_HEADER]: "1" },
			});
			pendingUpgrades.set(response, client as DeferredSocket);
			return response;
		},
	};
}

/**
 * The Claude Code routes on the origin. A turn on a box is relayed here
 * (Postgres rows, the held request polls them: no Worker); a turn whose step
 * runs in the chat's object has its MCP message passed to the Worker, which
 * checks the same grant and forwards it (the feed socket stays on the Worker).
 */
export function originClaudeCodeHost(options: {
	readonly env: Record_;
	readonly pool: Pool;
	readonly edgeUrl: string;
	readonly fetch?: typeof fetch;
}): ClaudeCodeEdgeHost {
	const { pool } = options;
	return {
		config: options.env,
		scope: async (run) => {
			const opened = openDatabaseScopeOnPool(pool);
			try {
				return await opened.run(run);
			} finally {
				await opened.close();
			}
		},
		chat: () => ({
			fetch: (request) =>
				forwardToEdge(options.fetch ?? fetch, options.edgeUrl, request),
		}),
	};
}
