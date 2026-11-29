import {
	workspaceHostPublicKey,
	workspaceHostSigningKey,
} from "../../domain/workspace-host-key";
import {
	WORKSPACE_HOST_AUDIENCE,
	WORKSPACE_HOST_ROLE,
	workspaceHostTunnels,
} from "../../domain/workspace-host-protocol";
import { withDatabaseScope } from "../adapters/database-scope";
import {
	claimWorkspaceHostSlot,
	consumeWorkspaceHostEnrollment,
	recordWorkspaceHostHeartbeat,
	workspaceHostActive,
} from "../adapters/workspace-hosts";
import type { EdgeExecutorEnvironment } from "./environment";
import { workspaceHostBundleFromR2 } from "./turn-box-bundle";
import { verifiedInstanceId } from "./turn-box-enroll";
import { routeWorkspaceHostEdge } from "./workspace-host-routes";

const CLOUDFLARE_API = "https://api.cloudflare.com/client/v4";

/** A slot's connector token, read with the stack's Tunnel Read token (cloudflare.run.ts). */
async function cloudflareTunnelToken(
	apiToken: string,
	accountId: string,
	tunnelId: string,
) {
	const response = await fetch(
		`${CLOUDFLARE_API}/accounts/${accountId}/cfd_tunnel/${tunnelId}/token`,
		{
			headers: { authorization: `Bearer ${apiToken}` },
			signal: AbortSignal.timeout(10_000),
		},
	);
	const body = (await response.json().catch(() => null)) as {
		result?: unknown;
	} | null;
	if (!response.ok || typeof body?.result !== "string")
		throw new Error(
			`Cloudflare answered the tunnel token read with ${response.status}.`,
		);
	return body.result;
}

/**
 * The Worker's entry for workspace hosts (/host/v1): 404 until the
 * Cloudflare stack wrote WORKSPACE_HOST_TUNNELS (YTIMESY_WORKSPACE_HOST_TUNNELS
 * on), 503 while the AWS account, the tunnel read token or the signing root
 * is missing. Each database call runs in its own scope.
 */
export async function routeWorkspaceHostWorker(
	request: Request,
	env: EdgeExecutorEnvironment,
): Promise<Response> {
	const tunnels = workspaceHostTunnels(env.WORKSPACE_HOST_TUNNELS);
	if (!tunnels) return new Response(null, { status: 404 });
	const accountId =
		env.YTIMESY_WORKSPACE_HOST_AWS_ACCOUNT_ID ?? env.TURN_BOX_AWS_ACCOUNT_ID;
	const signingKey = workspaceHostSigningKey(env);
	const apiToken = env.WORKSPACE_HOST_TUNNEL_API_TOKEN;
	if (!accountId || !/^\d{12}$/.test(accountId) || !signingKey || !apiToken)
		return new Response(null, { status: 503 });
	const scoped =
		<A extends unknown[], T>(run: (...args: A) => Promise<T>) =>
		(...args: A) =>
			withDatabaseScope(env.HYPERDRIVE.connectionString, () => run(...args));
	return routeWorkspaceHostEdge(request, {
		signingKey,
		publicKey: await workspaceHostPublicKey(signingKey),
		tunnels,
		verifyInstance: (headers) =>
			verifiedInstanceId(headers, {
				accountId,
				roleName: WORKSPACE_HOST_ROLE,
				audience: WORKSPACE_HOST_AUDIENCE,
			}),
		tunnelToken: (tunnelId) =>
			cloudflareTunnelToken(apiToken, tunnels.accountId, tunnelId),
		bundle: () => workspaceHostBundleFromR2(),
		ops: {
			consumeEnrollment: scoped(consumeWorkspaceHostEnrollment),
			claimSlot: scoped(claimWorkspaceHostSlot),
			heartbeat: scoped(recordWorkspaceHostHeartbeat),
			hostActive: scoped(workspaceHostActive),
		},
	});
}
