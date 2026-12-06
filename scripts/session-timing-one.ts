// Peak memory of reading ONE agent's store in a worker thread (counts only).
//   node --import tsx scripts/session-timing-one.ts <tool>
import os from "node:os";
import path from "node:path";
import { discoverInWorker } from "../packages/desktop/src/local/agent-sessions-run.ts";
import type { AgentTool } from "../src/local-sessions/types.ts";

const file = path.resolve(
	import.meta.dirname,
	"../packages/desktop/dist/agent-sessions-worker.cjs",
);
let peak = 0;
const sampler = setInterval(() => {
	peak = Math.max(peak, process.memoryUsage().rss);
}, 20);
const before = process.memoryUsage().rss;
const result = await discoverInWorker({
	file,
	home: os.homedir(),
	tool: process.argv[2] as AgentTool,
});
clearInterval(sampler);
console.log(
	process.argv[2],
	result.sessions.length,
	"sessions; rss MB before",
	Math.round(before / 1048576),
	"peak",
	Math.round(peak / 1048576),
);
