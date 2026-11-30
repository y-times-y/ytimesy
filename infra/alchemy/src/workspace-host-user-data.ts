/**
 * The workspace host launch template's user data:
 * infra/workspace-host/user-data.sh with its placeholders filled, built like
 * turn-box-user-data.ts. Its only value is the edge's URL; the rest is code
 * (the turn box's sigv4.mjs and the host's enroll.mjs). It holds no
 * credential: a host learns the edge's public key, its tunnel token and the
 * agent's download link by enrolling with its instance identity
 * (docs/infrastructure-as-code.md, "Workspace host fleet").
 */
export function workspaceHostUserData(input: {
	readonly template: string;
	readonly sigv4: string;
	readonly enroll: string;
	readonly edgeUrl: string;
}): string {
	if (!/^https:\/\/[A-Za-z0-9.-]+(:\d+)?$/.test(input.edgeUrl))
		throw new Error("The workspace host edge URL must be an https origin (no path, quotes or spaces).");
	const values: Record<string, string> = {
		__WORKSPACE_HOST_EDGE_URL__: input.edgeUrl,
		__SIGV4_MJS__: input.sigv4.replace(/\n$/, ""),
		__ENROLL_MJS__: input.enroll.replace(/\n$/, ""),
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
