import { ec2PreviewDomain, ec2PreviewPort } from "#/domain/ec2-preview";
import { parseMachineProviderKind } from "#/domain/machine-provider";
import { ec2WorkspaceMachinesFromEnv } from "../adapters/ec2-workspace/live";
import { previewGrants } from "../adapters/preview-grants";
import { peekAgentSessionMachine } from "../services/agent-session-machine";
import { serveEc2Preview } from "../services/ec2-preview";
import { previewHostname } from "../services/vm-edge-keys";

/** Whether this request is for an EC2 preview name (YTIMESY_EC2_PREVIEW_DOMAIN set and EC2 hosts configured). */
export function isEc2PreviewRequest(request: Request) {
	const domain = ec2PreviewDomain(process.env.YTIMESY_EC2_PREVIEW_DOMAIN);
	return (
		domain !== null &&
		ec2PreviewPort(new URL(request.url).hostname, domain) !== null &&
		ec2WorkspaceMachinesFromEnv() !== null
	);
}

/** Serves one EC2 preview request (inside a database scope): sign-in, cookie check, then the workspace host. */
export async function serveLiveEc2Preview(request: Request) {
	const domain = ec2PreviewDomain(process.env.YTIMESY_EC2_PREVIEW_DOMAIN);
	const machines = ec2WorkspaceMachinesFromEnv();
	const response =
		domain && machines
			? await serveEc2Preview(request, {
					domain,
					store: previewGrants,
					sessionMachine: async (scope) => {
						const { session, providerRef } =
							await peekAgentSessionMachine(scope);
						return {
							provider: parseMachineProviderKind(session?.machineProvider),
							providerRef:
								session?.projectId === scope.projectId ? providerRef : null,
						};
					},
					previewHostname,
					forward: machines.forwardHttp,
				})
			: null;
	return response ?? new Response("Not found", { status: 404 });
}
