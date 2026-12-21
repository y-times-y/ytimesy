// Starts the computer-tools helper through launchd (the way the app does) and
// asks it for its tools, a few apps and its own permission state.
//
//   node --import tsx scripts/ademark/computer-launch-probe.ts
//
// The permission state is the HELPER's own: it says what to enable for
// "ytimesy Computer Tools" in System Settings, whatever started this script.
import path from "node:path";
import { startLaunchdHelper } from "../../packages/desktop/src/computer/launchd.ts";
import { createMcpClient } from "../../packages/desktop/src/computer/mcp-client.ts";

const app =
	process.argv[2] ??
	path.resolve(
		import.meta.dirname,
		"../../packages/desktop/computer-tools/build/ytimesy Computer Tools.app",
	);
const started = await startLaunchdHelper({ app });
const client = createMcpClient(started.transport, { timeoutMs: 20_000 });
try {
	await client.initialize();
	console.log("tools:", (await client.listTools()).join(", "));
	const apps = await client.callTool("list_apps", { page_size: 2 });
	console.log("apps:", JSON.stringify(apps.structuredContent).slice(0, 200));
	const permissions = await client.callTool("permissions", {});
	console.log("permissions:", JSON.stringify(permissions.structuredContent));
} catch (error) {
	console.error(
		"failed:",
		(error as Error).message,
		"| helper stderr:",
		started.stderr(),
	);
	process.exitCode = 1;
} finally {
	client.close();
	await started.stop();
}
