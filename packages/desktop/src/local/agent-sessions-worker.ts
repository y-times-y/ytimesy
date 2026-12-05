/**
 * Reads one agent's session store off the main process (worker thread): the
 * readers are synchronous and a large store takes seconds. The main process
 * ends this worker when its time budget runs out.
 */
import { parentPort, workerData } from "node:worker_threads";
import type { AgentTool } from "../../../../src/local-sessions/index.ts";
import { discoverTool } from "./agent-sessions.ts";

const job = workerData as { home: string; tool: AgentTool };
parentPort?.postMessage(discoverTool(job.home, job.tool));
