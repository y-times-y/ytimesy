import type { InfraStage } from "./stages.ts";
import { WORKSPACE_HOSTS } from "./workspace-host-fleet.ts";

/**
 * The workspace hosts' Cloudflare Tunnels (cloudflare.run.ts): one per host
 * slot, as many as the fleet can hold. A host that enrolls gets one slot's
 * tunnel token; the edge reaches it at the slot's hostname, which the tunnel
 * sends to the agent on the host's localhost:8443.
 */
export type WorkspaceHostTunnelSlot = {
	readonly slot: number;
	readonly name: string;
	readonly hostname: string;
};

/**
 * The part after "host-<n>-": one level below the zone, which Cloudflare's free
 * Universal certificate covers. The first names (host-1.ws.ytimesy.com) were two
 * levels down: clients outside Cloudflare (the AWS origin) failed the TLS
 * handshake, read no host health, and the scaler held on host-unreachable with
 * 8 hosts running.
 */
const DOMAIN: Record<InfraStage, string> = {
	production: "ws.ytimesy.com",
	development: "ws-dev.ytimesy.com",
};

export function workspaceHostTunnelSlots(stage: InfraStage): WorkspaceHostTunnelSlot[] {
	return Array.from({ length: WORKSPACE_HOSTS.maxSize }, (_, at) => ({
		slot: at + 1,
		name: `ytimesy-workspace-host-${stage}-${at + 1}`,
		hostname: `host-${at + 1}-${DOMAIN[stage]}`,
	}));
}

/**
 * The agent's self-signed certificate is not verified by the tunnel; the
 * edge signs every request and the agent checks that signature.
 */
export function workspaceHostIngress(hostname: string) {
	return [
		{ hostname, service: "https://localhost:8443", originRequest: { noTLSVerify: true } },
		{ service: "http_status:404" },
	];
}

/** Off unless asked for, so the Cloudflare plan is unchanged by default. */
export function workspaceHostTunnelsEnabled(env: Record<string, string | undefined>) {
	return env.YTIMESY_WORKSPACE_HOST_TUNNELS === "true";
}
