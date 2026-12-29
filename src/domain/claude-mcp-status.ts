import { CLAUDE_CODE_MCP_SERVER } from "./claude-code-stream";

/**
 * Claude Code's own word on its tool servers (the answer to `mcp_status`, which
 * it gives while it still connects; measured on 2.1.357). Only names and states
 * are read: the answer also holds the person's addresses and keys.
 */
export type McpServerState = { readonly name: string; readonly state: string };

/** Null when the line is not such an answer. */
export function mcpServerStates(line: string): McpServerState[] | null {
	if (!line.includes('"mcpServers"')) return null;
	try {
		const event = JSON.parse(line) as {
			type?: string;
			response?: { response?: { mcpServers?: unknown } };
		};
		const servers = event.response?.response?.mcpServers;
		if (event.type !== "control_response" || !Array.isArray(servers))
			return null;
		return servers.flatMap((server) =>
			typeof server?.name === "string" && typeof server.status === "string"
				? [{ name: server.name, state: server.status }]
				: [],
		);
	} catch {
		return null;
	}
}

/** The servers a message waits for, by the names the person knows; ytimesy's own is not news. */
export function connectingServers(states: readonly McpServerState[]): string[] {
	return states
		.filter(
			({ name, state }) =>
				state === "pending" && name !== CLAUDE_CODE_MCP_SERVER,
		)
		.map(({ name }) =>
			name
				.replace(/^plugin:[^:]+:/, "")
				.replace(/^claude\.ai /, "")
				.slice(0, 40),
		);
}
