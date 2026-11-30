import {
	workspaceHostPublicKey,
	workspaceHostSigningKey,
} from "../../domain/workspace-host-key";
import {
	WORKSPACE_HOST_AUDIENCE,
	WORKSPACE_HOST_ROLE,
	workspaceHostTunnels,
	workspaceHostTunnelToken,
} from "../../domain/workspace-host-protocol";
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
import { workspaceHostScope } from "./workspace-host-scope";

/**
 * The Worker's entry for workspace hosts (/host/v1): 404 until the
 * Cloudflare stack wrote WORKSPACE_HOST_TUNNELS (YTIMESY_WORKSPACE_HOST_TUNNELS
 * on), 503 while the AWS account or the signing root
 * is missing. Each slot's tunnel connector token is its own binding
 * (WORKSPACE_HOST_TUNNEL_TOKEN_<slot>). Each database call runs in its own scope.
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
	if (!accountId || !/^\d{12}$/.test(accountId) || !signingKey)
		return new Response(null, { status: 503 });
	const scoped = workspaceHostScope(env.HYPERDRIVE.connectionString);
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
		tunnelToken: async (tunnelId) => {
			const token = workspaceHostTunnelToken(
				env as unknown as Record<string, unknown>,
				tunnels.slots,
				tunnelId,
			);
			if (!token)
				throw new Error("No connector token is bound for this tunnel.");
			return token;
		},
		bundle: () => workspaceHostBundleFromR2(),
		ops: {
			consumeEnrollment: scoped(consumeWorkspaceHostEnrollment),
			claimSlot: scoped(claimWorkspaceHostSlot),
			heartbeat: scoped(recordWorkspaceHostHeartbeat),
			hostActive: scoped(workspaceHostActive),
		},
	});
}
