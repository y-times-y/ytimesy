// A stdio MCP server that forwards to one loopback MCP endpoint of the app
// (local-browser-mcp.ts). ACP agents start MCP servers as programs and speak
// MCP to them over stdio; the app's tools live behind a per-turn loopback
// HTTP endpoint with a bearer token, so this is the thin pipe between them.
// Arguments come from the environment (YTIMESY_MCP_URL, YTIMESY_MCP_TOKEN),
// never the command line. One JSON message per line in, one per line out.
import { createInterface } from "node:readline";

const url = process.env.YTIMESY_MCP_URL;
const token = process.env.YTIMESY_MCP_TOKEN;
if (!url || !token || !/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(url)) {
	process.stderr.write("ytimesy MCP bridge: no loopback endpoint.\n");
	process.exit(2);
}

const lines = createInterface({ input: process.stdin });
let chain = Promise.resolve();
lines.on("line", (line) => {
	if (!line.trim()) return;
	// In order: a reply to one line is written before the next line is sent.
	chain = chain.then(async () => {
		let id = null;
		try {
			id = JSON.parse(line).id ?? null;
		} catch {
			// Not JSON: the endpoint answers the parse error.
		}
		try {
			const response = await fetch(url, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					accept: "application/json",
					authorization: `Bearer ${token}`,
				},
				body: line,
			});
			const body = await response.text();
			if (body.trim()) process.stdout.write(`${body.trim()}\n`);
		} catch (error) {
			if (id !== null)
				process.stdout.write(
					`${JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32603, message: String(error.message ?? error) } })}\n`,
				);
		}
	});
});
lines.on("close", () => chain.then(() => process.exit(0)));
