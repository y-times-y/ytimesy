import { randomUUID } from "node:crypto";
import { publicModelEndpoint } from "#/domain/model-connection";
import { discoverConnectionModels } from "#/server/adapters/model-catalog";
import { saveModelConnection } from "#/server/adapters/model-connections";
import { modelEndpointTransport } from "#/server/adapters/model-endpoint";
import { seal } from "#/server/auth/token-vault";

/**
 * An Anthropic-protocol connection for a load user at an endpoint of the
 * test's choosing (the fake model Worker, infra/fake-model). The normal
 * connection path pins the Anthropic provider to api.anthropic.com, so
 * this is the one place that stores a different base URL for it; it is used
 * only by the load-user seed, behind the test capability token.
 *
 * The endpoint guard is not bypassed: the catalog read here and every later
 * turn go through `modelEndpointTransport`, which refuses any host that
 * resolves to a non-public address. Pass an existing connection's `id` to
 * re-point it in place (same id, so chats keep their model route).
 */
export async function connectAnthropicEndpoint(
	userId: string,
	input: { label: string; apiKey: string; baseUrl: string; id?: string },
): Promise<void> {
	const baseUrl = publicModelEndpoint(input.baseUrl);
	const id = input.id ?? randomUUID();
	const transport = modelEndpointTransport(baseUrl);
	try {
		const models = await discoverConnectionModels(
			{ provider: "anthropic", baseUrl, apiKey: input.apiKey },
			transport.fetch,
		);
		if (!models.length) throw new Error("This endpoint returned no models.");
		await saveModelConnection(
			userId,
			{
				id,
				provider: "anthropic",
				label: input.label,
				baseUrl,
				models,
				sealedCredential: await seal(
					JSON.stringify({ id, userId, apiKey: input.apiKey }),
					{ purpose: "model-credential", userId },
				),
			},
			Boolean(input.id),
		);
	} finally {
		await transport.close();
	}
}
