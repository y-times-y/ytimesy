// Timing and memory of "Continue a session" discovery on this computer's real home.
// Counts and times only: no titles, paths or content are printed.
//   (cd packages/desktop && node build.mjs) && node --import tsx scripts/session-timing.ts
import os from "node:os";
import path from "node:path";
import { createAgentSessionService } from "../packages/desktop/src/local/agent-sessions.ts";
import { discoverInWorker } from "../packages/desktop/src/local/agent-sessions-run.ts";
import { AGENT_TOOLS } from "../src/local-sessions/types.ts";

const file = path.resolve(
	import.meta.dirname,
	"../packages/desktop/dist/agent-sessions-worker.cjs",
);
const home = os.homedir();
const mb = (bytes: number) => Math.round(bytes / 1048576);
let peak = 0;
const sampler = setInterval(() => {
	peak = Math.max(peak, process.memoryUsage().rss);
}, 50);

const per: Record<string, string> = {};
const service = createAgentSessionService({
	home,
	discover: async (tool) => {
		const started = performance.now();
		try {
			const result = await discoverInWorker({ file, home, tool });
			per[tool] =
				`${result.sessions.length} sessions, ${Math.round(performance.now() - started)} ms`;
			return result;
		} catch (error) {
			per[tool] =
				`failed (${error instanceof Error ? error.message : "error"}) after ${Math.round(performance.now() - started)} ms`;
			throw error;
		}
	},
	read: async () => {
		throw new Error("not used");
	},
});
const rssBefore = process.memoryUsage().rss;
let t = performance.now();
const first = await service.list();
const firstMs = Math.round(performance.now() - t);
t = performance.now();
await service.list();
const cachedMs = Math.round(performance.now() - t);
t = performance.now();
await service.list({ refresh: true });
const refreshMs = Math.round(performance.now() - t);
await new Promise((resolve) => setTimeout(resolve, 3000));
const rssAfter = process.memoryUsage().rss;
clearInterval(sampler);
console.log(
	JSON.stringify(
		{
			tools: AGENT_TOOLS.length,
			sessionsListed: first.sessions.length,
			truncated: first.truncated,
			problems: first.problems.length,
			firstListMs: firstMs,
			cachedListMs: cachedMs,
			refreshListMs: refreshMs,
			perTool: per,
			mainRssMb: {
				before: mb(rssBefore),
				peak: mb(peak),
				after3s: mb(rssAfter),
			},
		},
		null,
		2,
	),
);
