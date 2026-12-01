import type { z } from "zod";
import {
	type ORIGIN_SHIM_METHODS,
	ORIGIN_SHIM_PREFIX,
	type OriginShimMethod,
	signOriginShimCall,
} from "../../domain/origin-shim";

type Input<M extends OriginShimMethod> = z.input<
	(typeof ORIGIN_SHIM_METHODS)[M]["input"]
>;

export class EdgeShimError extends Error {
	constructor(
		readonly method: OriginShimMethod,
		readonly status: number,
	) {
		super(`The edge refused ${method} (HTTP ${status}).`);
		this.name = "EdgeShimError";
	}
}

/**
 * The origin's way into the chat's Durable Object: one signed HTTP request per
 * call to the edge Worker's /internal/origin/v1/* route (origin-shim.ts).
 * Nothing else of the edge is reachable with this key.
 */
export class EdgeDoClient {
	constructor(
		private readonly options: {
			readonly edgeUrl: string;
			readonly secret: string;
			readonly fetch?: typeof fetch;
			readonly now?: () => number;
			readonly timeoutMs?: number;
		},
	) {}

	async call<M extends OriginShimMethod>(
		method: M,
		input: Input<M>,
	): Promise<unknown> {
		const body = JSON.stringify(input);
		const headers = await signOriginShimCall(
			this.options.secret,
			method,
			body,
			(this.options.now ?? Date.now)(),
		);
		const response = await (this.options.fetch ?? fetch)(
			new URL(`${ORIGIN_SHIM_PREFIX}${method}`, this.options.edgeUrl).href,
			{
				method: "POST",
				headers: { ...headers, "content-type": "application/json" },
				body,
				redirect: "manual",
				signal: AbortSignal.timeout(this.options.timeoutMs ?? 20_000),
			},
		);
		if (!response.ok) {
			await response.body?.cancel().catch(() => undefined);
			throw new EdgeShimError(method, response.status);
		}
		const answer = (await response.json()) as { result?: unknown };
		return answer.result ?? null;
	}

	async claudeRunnerPlacement(
		turn: {
			user_id: string;
			session_id: string;
		},
		candidate: string,
	) {
		const answer = (await this.call("claude-runner-placement", {
			userId: turn.user_id,
			sessionId: turn.session_id,
			candidate,
		})) as { runner?: string } | null;
		if (!answer?.runner) throw new Error("The edge named no Claude runner.");
		return answer.runner;
	}

	noteBoxTurn(
		turn: {
			user_id: string;
			session_id: string;
			id: string;
			lease_id?: string | null;
		},
		turnStatus: string,
		items: readonly unknown[],
	) {
		return this.call("note-box-turn", {
			userId: turn.user_id,
			sessionId: turn.session_id,
			turnId: turn.id,
			leaseId: turn.lease_id ?? "",
			turnStatus,
			items: [...items],
		});
	}

	admit() {
		return this.call("admit", {});
	}

	runJobs(id?: string) {
		return this.call("run-jobs", id ? { id } : {});
	}
}
