import { z } from "zod";

/**
 * How a workspace host (infra/workspace-host, "workspace host v1") joins the
 * edge: it signs an STS GetCallerIdentity request with its instance role
 * (like a turn box, src/server/edge/turn-box-enroll.ts) under its OWN
 * audience and role, so a host's proof is never a turn box enrollment and a
 * box's never a host's. The edge answers with one of the fixed tunnel slots.
 */
export const WORKSPACE_HOST_AUDIENCE = "ytimesy-workspace-host-edge";
export const WORKSPACE_HOST_ROLE = "ytimesy-workspace-host";
export const WORKSPACE_HOST_API_PREFIX = "/host/v1";
export const WORKSPACE_HOST_PATHS = {
	enroll: `${WORKSPACE_HOST_API_PREFIX}/enroll`,
	heartbeat: `${WORKSPACE_HOST_API_PREFIX}/heartbeat`,
	bundle: `${WORKSPACE_HOST_API_PREFIX}/bundle`,
} as const;
/** A slot whose host has not been seen for this long may go to another host. */
export const WORKSPACE_HOST_SILENT_AFTER_MS = 2 * 60 * 1000;

export type WorkspaceHostSlot = {
	readonly slot: number;
	readonly hostname: string;
};
export type WorkspaceHostTunnelSlot = WorkspaceHostSlot & {
	readonly tunnelId: string;
};
export type WorkspaceHostTunnels = {
	readonly accountId: string;
	readonly slots: readonly WorkspaceHostTunnelSlot[];
};

const tunnelsSetting = z
	.object({
		accountId: z.string().regex(/^[a-f0-9]{32}$/),
		slots: z
			.array(
				z
					.object({
						slot: z.number().int().min(1).max(64),
						tunnelId: z.uuid(),
						hostname: z
							.string()
							.regex(
								/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/,
							),
					})
					.strict(),
			)
			.min(1)
			.max(64),
	})
	.strict()
	.refine(
		({ slots }) =>
			new Set(slots.map(({ slot }) => slot)).size === slots.length &&
			new Set(slots.map(({ hostname }) => hostname)).size === slots.length,
	);

/** WORKSPACE_HOST_TUNNELS (written by infra/alchemy/cloudflare.run.ts), or null when absent or malformed. */
export function workspaceHostTunnels(
	setting: string | undefined,
): WorkspaceHostTunnels | null {
	if (!setting) return null;
	try {
		const parsed = tunnelsSetting.safeParse(JSON.parse(setting));
		return parsed.success ? parsed.data : null;
	} catch {
		return null;
	}
}

/** The edge binding that holds one slot's tunnel connector token (a secret written by cloudflare.run.ts). */
export function tunnelTokenBindingName(slot: number) {
	return `WORKSPACE_HOST_TUNNEL_TOKEN_${slot}`;
}

/**
 * The connector token of a slot's tunnel, from that slot's own binding. The
 * edge holds no Cloudflare API token: a Tunnel Read token cannot fetch a
 * connector token (401), and one that could would also be able to change
 * tunnels. Null for an unknown tunnel or a missing or blank binding.
 */
export function workspaceHostTunnelToken(
	env: Readonly<Record<string, unknown>>,
	slots: readonly { readonly slot: number; readonly tunnelId: string }[],
	tunnelId: string,
): string | null {
	const slot = slots.find((candidate) => candidate.tunnelId === tunnelId)?.slot;
	if (slot === undefined) return null;
	const token = env[tunnelTokenBindingName(slot)];
	return typeof token === "string" && token.trim() ? token : null;
}

export function isWorkspaceHostEdgePath(path: string) {
	return (
		path === WORKSPACE_HOST_API_PREFIX ||
		path.startsWith(`${WORKSPACE_HOST_API_PREFIX}/`)
	);
}
