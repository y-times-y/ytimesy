// Counts only: how many sessions each coding agent has on this computer. No titles, paths or content.
//   node --import tsx scripts/session-counts.ts
import os from "node:os";
import { discoverTool } from "../packages/desktop/src/local/agent-sessions.ts";
import { AGENT_TOOLS } from "../src/local-sessions/types.ts";

for (const tool of AGENT_TOOLS) {
	const result = discoverTool(os.homedir(), tool);
	console.log(
		`${tool}: ${result.sessions.length}${result.error ? " (unreadable)" : ""}${result.needsNewerNode ? " (needs newer node)" : ""}`,
	);
}
