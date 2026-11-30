import { AsyncLocalStorage } from "node:async_hooks";

/**
 * The Worker invocation (fetch or scheduled) a job is admitted from. Its
 * waitUntil lets a newly queued job start at once, in a Worker billed for CPU
 * only. A Durable Object has none: its jobs wait for the minute's cron.
 */
const context = new AsyncLocalStorage<Pick<ExecutionContext, "waitUntil">>();

export function withJobExecutionContext<T>(
	ctx: Pick<ExecutionContext, "waitUntil"> | undefined,
	run: () => T,
): T {
	return ctx ? context.run(ctx, run) : run();
}

export function jobExecutionContext() {
	return context.getStore();
}
