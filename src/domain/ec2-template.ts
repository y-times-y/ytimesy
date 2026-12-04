import { createHash } from "node:crypto";

/**
 * A project's template on EC2 hosts: a Docker image of its checkout after
 * setup. The name carries a hash of the project id, so a template is only
 * ever asked for by (and built from) one project. It never holds a token or a
 * user secret: the host hands tokens to git on stdin only.
 */
const PREFIX = "p";
const SNAPSHOT_ID_PREFIX = "ec2-template:";

/** Older than this, a template is rebuilt the next time its project's chat starts (it still serves chats meanwhile). */
export const TEMPLATE_STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

function projectKey(projectId: string) {
	return createHash("sha256")
		.update(`ec2-template:${projectId}`)
		.digest("hex")
		.slice(0, 20);
}

/** `p<20 hex of the project>-<build time in base 36 seconds>`: lower case, 8 to 64 characters. */
export function ec2TemplateName(projectId: string, builtAt: Date) {
	const stamp = Math.floor(builtAt.getTime() / 1000).toString(36);
	return `${PREFIX}${projectKey(projectId)}-${stamp}`;
}

/** When a template was built (its name's stamp), or null for a name that is not a project template. */
export function ec2TemplateBuiltAt(name: string) {
	const match = /^p[0-9a-f]{20}-([0-9a-z]{1,10})$/.exec(name);
	if (!match?.[1]) return null;
	const seconds = Number.parseInt(match[1], 36);
	return Number.isFinite(seconds) ? new Date(seconds * 1000) : null;
}

/** Whether `name` was made for exactly this project. */
export function isEc2TemplateOfProject(name: string, projectId: string) {
	return (
		name.startsWith(`${PREFIX}${projectKey(projectId)}-`) &&
		/^[a-z0-9-]{8,64}$/.test(name)
	);
}

/** What a build records where a Freestyle build records its snapshot id. */
export function ec2TemplateSnapshotId(name: string) {
	return `${SNAPSHOT_ID_PREFIX}${name}`;
}

/**
 * Whether a recorded snapshot id names an EC2 template image. Such an id is
 * not a Freestyle snapshot: every Freestyle boundary must check this first.
 */
export function isEc2TemplateRef(snapshotId: string | null | undefined) {
	return Boolean(snapshotId?.startsWith(SNAPSHOT_ID_PREFIX));
}

/** The id when it is a Freestyle snapshot; null for no id or an EC2 template ref. */
export function freestyleSnapshotId(snapshotId: string | null | undefined) {
	return snapshotId && !isEc2TemplateRef(snapshotId) ? snapshotId : null;
}

export function ec2TemplateFromSnapshotId(
	snapshotId: string | null | undefined,
) {
	return snapshotId?.startsWith(SNAPSHOT_ID_PREFIX)
		? snapshotId.slice(SNAPSHOT_ID_PREFIX.length)
		: null;
}

export function templateIsStale(builtAt: Date | null, now: Date) {
	return (
		!builtAt || now.getTime() - builtAt.getTime() > TEMPLATE_STALE_AFTER_MS
	);
}
