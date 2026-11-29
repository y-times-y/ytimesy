/**
 * The workspace host launch template's user data:
 * infra/workspace-host/user-data.sh with its placeholders filled, built like
 * turn-box-user-data.ts. It holds no credential: the bundle URL and the
 * public key are public values, and a host gets its Cloudflare Tunnel token
 * by enrolling with its instance identity (docs/infrastructure-as-code.md).
 */
export function workspaceHostUserData(input: {
	readonly template: string;
	readonly bundleUrl: string;
	readonly publicKey: string;
}): string {
	if (!/^https:\/\/[^\s'"]+$/.test(input.bundleUrl))
		throw new Error("The workspace host bundle URL must be an https URL without quotes or spaces.");
	if (/PRIVATE KEY/.test(input.publicKey) || /['\n]/.test(input.publicKey.trim()))
		throw new Error("The workspace host public key must be a single-line public key.");
	const values: Record<string, string> = {
		__WORKSPACE_HOST_BUNDLE_URL__: input.bundleUrl,
		__WORKSPACE_HOST_PUBLIC_KEY__: input.publicKey.trim(),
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
