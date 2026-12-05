import { z } from "zod";

/** Where a chat's machine lives; provider_ref is that provider's plain id. */
export const machineProviderKind = z.enum(["freestyle", "ec2"]);
export type MachineProviderKind = z.infer<typeof machineProviderKind>;
export const DEFAULT_MACHINE_PROVIDER: MachineProviderKind = "freestyle";

/** A stored value as a provider; anything unknown is Freestyle, as every row was before the column. */
export function parseMachineProviderKind(value: unknown): MachineProviderKind {
	const parsed = machineProviderKind.safeParse(value);
	return parsed.success ? parsed.data : DEFAULT_MACHINE_PROVIDER;
}

/**
 * Thrown when a chat's machine provider has no such operation yet (an EC2
 * workspace has no terminal, desktop, preview, network policy, snapshots or
 * retention in milestone 1). Its message is safe to show the user.
 */
export class MachineOperationUnavailable extends Error {
	readonly _tag = "MachineOperationUnavailable";
	constructor(
		readonly provider: MachineProviderKind,
		readonly operation: string,
	) {
		super(`${operation} is not available on this machine yet.`);
		this.name = "MachineOperationUnavailable";
	}
}

/** YTIMESY_EC2_WORKSPACE_USERS: comma-separated user ids, or "*" for everyone. */
export function ec2WorkspaceUsers(
	value: string | undefined,
): ReadonlySet<string> {
	return new Set(
		(value ?? "")
			.split(",")
			.map((id) => id.trim())
			.filter(Boolean),
	);
}

/**
 * Whether a new machine of this user may be placed on EC2 (Ec2State.enabled
 * and userAllowed in workspace-placement.ts). Off unless YTIMESY_EC2_WORKSPACES
 * is "1" or "true". Machines already on EC2 keep being served either way.
 */
/**
 * Whether a user is named in a list: by exact id, or by a prefix entry that
 * ends in "*" (a family such as "ytimesy-load-*", the synthetic load users). A
 * bare "*" is not a prefix here: it means everyone only where a caller says so.
 */
export function userListed(users: ReadonlySet<string>, userId: string) {
	if (users.has(userId)) return true;
	for (const entry of users)
		if (
			entry.length > 1 &&
			entry.endsWith("*") &&
			userId.startsWith(entry.slice(0, -1))
		)
			return true;
	return false;
}

export function ec2WorkspacesAllowedFor(
	env: {
		readonly YTIMESY_EC2_WORKSPACES?: string;
		readonly YTIMESY_EC2_WORKSPACE_USERS?: string;
		readonly YTIMESY_EC2_PREFER_USERS?: string;
		/** "1": EC2 is where every allowed user's new workspaces start; Freestyle is the fallback. */
		readonly YTIMESY_EC2_FIRST?: string;
	},
	userId: string,
) {
	const enabled = /^(1|true)$/i.test(env.YTIMESY_EC2_WORKSPACES?.trim() ?? "");
	const users = ec2WorkspaceUsers(env.YTIMESY_EC2_WORKSPACE_USERS);
	const userAllowed = users.has("*") || userListed(users, userId);
	// An owner trial names its users one by one ("*" never means everyone here)
	// and only counts for a user who is also allowed.
	const first = /^(1|true)$/i.test(env.YTIMESY_EC2_FIRST?.trim() ?? "");
	const preferred =
		userAllowed &&
		(first ||
			userListed(ec2WorkspaceUsers(env.YTIMESY_EC2_PREFER_USERS), userId));
	return { enabled, userAllowed, preferred };
}

/** YTIMESY_EC2_WORKSPACE_HOSTS: comma-separated base URLs (http or https); others are dropped. */
export function ec2WorkspaceHosts(
	value: string | undefined,
): readonly string[] {
	return [
		...new Set(
			(value ?? "")
				.split(",")
				.map((url) => url.trim())
				.filter((url) => {
					try {
						return /^https?:$/.test(new URL(url).protocol);
					} catch {
						return false;
					}
				}),
		),
	];
}

const SESSION_SLUG = /^ytimesy-ag-([0-9a-f]{16})(?:-r\d+)?$/;

/**
 * The uuid range of the chats whose machine slug this is
 * (agentSessionMachineSlug keeps the first 16 hex digits of the chat id),
 * or null for a slug that is not a chat machine's.
 */
export function sessionIdRangeOfMachineSlug(slug: string) {
	const hex = SESSION_SLUG.exec(slug)?.[1];
	if (!hex) return null;
	const head = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`;
	return {
		from: `${head}-0000-000000000000`,
		to: `${head}-ffff-ffffffffffff`,
	};
}
