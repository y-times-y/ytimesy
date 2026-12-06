/**
 * The workspace host launch template's user data:
 * infra/workspace-host/user-data.sh with its placeholders filled, built like
 * turn-box-user-data.ts. Its only value is the edge's URL; the rest is code
 * (the turn box's sigv4.mjs and the host's enroll.mjs). It holds no
 * credential: a host learns the edge's public key, its tunnel token and the
 * agent's download link by enrolling with its instance identity
 * (docs/infrastructure-as-code.md, "Workspace host fleet").
 */
export type WorkspaceHostRuntime = "docker" | "firecracker";

/**
 * A program as embedded in user data: whole-line comments and blank lines left out (the 16 KB limit; the source
 * file keeps them). Only lines that start with // or a block-comment mark are dropped, so a URL in a string stays.
 */
export function embeddedSource(source: string): string {
	return source
		.split("\n")
		.filter((line) => line.trim() !== "" && !/^\s*(\/\/|\/\*|\*)/.test(line))
		.join("\n");
}

export function workspaceHostUserData(input: {
	readonly template: string;
	readonly sigv4: string;
	readonly enroll: string;
	readonly edgeUrl: string;
	/** Docker with gVisor (the default) or Firecracker (infra/workspace-host/image/host-setup.sh). */
	readonly runtime?: WorkspaceHostRuntime;
}): string {
	const runtime = input.runtime ?? "docker";
	if (runtime !== "docker" && runtime !== "firecracker") throw new Error("The workspace host runtime is docker or firecracker.");
	if (!/^https:\/\/[A-Za-z0-9.-]+(:\d+)?$/.test(input.edgeUrl))
		throw new Error("The workspace host edge URL must be an https origin (no path, quotes or spaces).");
	const values: Record<string, string> = {
		__WORKSPACE_HOST_EDGE_URL__: input.edgeUrl,
		__WORKSPACE_HOST_RUNTIME__: runtime,
		__SIGV4_MJS__: embeddedSource(input.sigv4),
		__ENROLL_MJS__: embeddedSource(input.enroll),
	};
	let script = input.template;
	for (const [placeholder, value] of Object.entries(values)) {
		if (!script.includes(placeholder))
			throw new Error(`user-data.sh no longer has ${placeholder}.`);
		script = script.split(placeholder).join(value);
	}
	const left = script.match(/__[A-Z0-9_]+__/);
	if (left) throw new Error(`user-data.sh has an unfilled placeholder ${left[0]}.`);
	// EC2 caps user data at 16 KB before base64.
	if (Buffer.byteLength(script) >= 16_000)
		throw new Error("The workspace host user data would exceed 16 KB.");
	return script;
}
