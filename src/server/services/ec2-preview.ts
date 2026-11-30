import {
	ec2PreviewHostname,
	ec2PreviewPort,
	ec2PreviewRuleId,
} from "#/domain/ec2-preview";
import { WorkspaceId } from "#/domain/ids";
import type { MachineProviderKind } from "#/domain/machine-provider";
import type {
	PreviewGrantStore,
	PreviewRouteScopes,
} from "../adapters/preview-grants";
import { previewAccess, privatePreview } from "./vm-edge-auth";

export type Ec2PreviewDependencies = {
	/** The EC2 preview domain (YTIMESY_EC2_PREVIEW_DOMAIN). */
	readonly domain: string;
	readonly store: PreviewGrantStore & PreviewRouteScopes;
	/** The chat's machine now: its provider and plain id. */
	readonly sessionMachine: (scope: {
		userId: string;
		projectId: string;
		sessionId: string;
	}) => Promise<{
		provider: MachineProviderKind;
		providerRef: string | null;
	}>;
	/** vm-edge-keys previewHostname: the keyed Freestyle-style name of a machine's port. */
	readonly previewHostname: (providerRef: string, port: number) => string;
	readonly forward: (
		id: WorkspaceId,
		port: number,
		request: Request,
	) => Promise<Response>;
	readonly now?: number;
};

const unreachable = () =>
	new Response(
		"<!doctype html><title>Preview unavailable</title><p>The app in this preview is not answering. Start it in the chat and reload.</p>",
		{
			status: 502,
			headers: {
				"content-type": "text/html; charset=utf-8",
				"cache-control": "no-store",
			},
		},
	);

/**
 * The edge's own preview of an EC2 workspace's port; null when the request
 * is not for an EC2 preview name. The cookie sign-in is Freestyle's forward
 * auth (previewAccess); a valid cookie is also checked against the chat's
 * current machine, whose keyed name must still be this host, so a replaced
 * or moved machine's old link opens nothing. The request then goes to the
 * workspace host, which forwards it to the container.
 */
export async function serveEc2Preview(
	request: Request,
	dependencies: Ec2PreviewDependencies,
): Promise<Response | null> {
	const url = new URL(request.url);
	const host = url.hostname.toLowerCase();
	const port = ec2PreviewPort(host, dependencies.domain);
	if (port === null) return null;
	const rule = ec2PreviewRuleId(host);
	const access = await previewAccess({
		rule,
		uri: `${url.pathname}${url.search}`,
		cookie: request.headers.get("cookie"),
		now: dependencies.now ?? Date.now(),
		store: dependencies.store,
	});
	if ("response" in access) return access.response;
	const scope = await dependencies.store.scope(rule);
	if (!scope || scope.userId !== access.user) return privatePreview();
	const machine = await dependencies.sessionMachine(scope);
	if (machine.provider !== "ec2" || !machine.providerRef)
		return privatePreview();
	const current = ec2PreviewHostname(
		dependencies.previewHostname(machine.providerRef, port),
		dependencies.domain,
	);
	if (current !== host) return privatePreview();
	try {
		const response = await dependencies.forward(
			WorkspaceId(machine.providerRef),
			port,
			request,
		);
		if (response.status === 101) return response;
		const headers = new Headers(response.headers);
		headers.set("Cache-Control", "private, no-store");
		return new Response(response.body, {
			status: response.status,
			statusText: response.statusText,
			headers,
		});
	} catch {
		return unreachable();
	}
}
