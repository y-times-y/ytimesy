/**
 * The origin launch template's user data: infra/origin/user-data.sh with its
 * placeholders filled, built like workspace-host-user-data.ts. Every value is
 * a name or a number (a bucket, a parameter prefix, ports); it holds no
 * credential and no release (the instance reads both from SSM and S3).
 */
export function originUserData(input: {
	readonly template: string;
	readonly region: string;
	readonly bucket: string;
	readonly ssmPrefix: string;
	readonly logGroup: string;
	readonly webPort: number;
	readonly edgePort: number;
	readonly keepReleases: number;
}): string {
	if (!/^[a-z]{2}-[a-z]+-\d$/.test(input.region))
		throw new Error("The origin region must look like us-east-1.");
	if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(input.bucket))
		throw new Error("The origin release bucket name is not a valid S3 bucket name.");
	if (!/^\/[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)*$/.test(input.ssmPrefix))
		throw new Error("The origin SSM prefix must be a path like /ytimesy/origin (no trailing slash, quotes or spaces).");
	if (!/^\/[A-Za-z0-9_./-]+$/.test(input.logGroup))
		throw new Error("The origin log group name has characters the script cannot quote.");
	for (const port of [input.webPort, input.edgePort])
		if (!Number.isInteger(port) || port < 1024 || port > 65535)
			throw new Error("The origin ports must be integers from 1024 to 65535.");
	if (input.webPort === input.edgePort)
		throw new Error("The web and edge origin ports must differ.");
	if (!Number.isInteger(input.keepReleases) || input.keepReleases < 2)
		throw new Error("The origin keeps at least 2 releases (the current one and a rollback).");
	const values: Record<string, string> = {
		__REGION__: input.region,
		__RELEASE_BUCKET__: input.bucket,
		__SSM_PREFIX__: input.ssmPrefix,
		__LOG_GROUP__: input.logGroup,
		__WEB_PORT__: String(input.webPort),
		__EDGE_PORT__: String(input.edgePort),
		__KEEP_RELEASES__: String(input.keepReleases),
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
		throw new Error("The origin user data would exceed 16 KB.");
	return script;
}
