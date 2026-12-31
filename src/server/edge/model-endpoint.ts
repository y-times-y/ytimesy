import { UnsupportedEdgeModelEndpoint } from "../../domain/api-turn-failure";
import { DIRECT_MODEL_ENDPOINTS } from "../../domain/browse-models";
import { customEndpointProblem } from "../../domain/custom-model-endpoint";
import { permittedLoadModelOrigin } from "../../domain/load-model-origin";
import {
	MODEL_PROVIDERS,
	publicModelEndpoint,
} from "../../domain/model-connection";
import { withModelEndpointFactory } from "../adapters/model-endpoint";

const officialEndpoints = new Set([
	...Object.values(DIRECT_MODEL_ENDPOINTS),
	...Object.values(MODEL_PROVIDERS).flatMap((provider) =>
		provider.baseUrl ? [provider.baseUrl] : [],
	),
]);

/**
 * Native fetch for the providers' endpoints and a person's own. Private
 * addresses behind a public name: Cloudflare refuses them (custom-model-endpoint.ts).
 */
export function edgeModelEndpointTransport(
	baseUrl: string,
	transport: typeof globalThis.fetch = globalThis.fetch.bind(globalThis),
	userId?: string,
	loadModelOrigin: string | undefined = process.env.YTIMESY_LOAD_MODEL_ORIGIN,
) {
	const endpoint = publicModelEndpoint(baseUrl);
	// Load tests: a flagged load user may reach the one fake model origin the
	// deploy names (load-model-origin.ts), the same exception turn boxes get.
	const loadOrigin = userId
		? permittedLoadModelOrigin(userId, endpoint, loadModelOrigin)
		: undefined;
	if (
		!officialEndpoints.has(endpoint) &&
		!loadOrigin &&
		customEndpointProblem(endpoint)
	)
		throw new UnsupportedEdgeModelEndpoint();
	const allowed = new URL(endpoint);
	const apiPath = allowed.pathname.replace(/\/+$/, "");
	const fetch: typeof globalThis.fetch = async (input, init) => {
		const request = new Request(input, { ...init, redirect: "manual" });
		const target = new URL(request.url);
		if (
			target.origin !== allowed.origin ||
			target.username ||
			target.password ||
			!(
				target.pathname === apiPath || target.pathname.startsWith(`${apiPath}/`)
			)
		)
			throw new Error("Model endpoint origin or API path changed.");
		// Bound only the wait for the response to start; long reasoning streams
		// legitimately outlast two minutes.
		const started = new AbortController();
		const timer = setTimeout(
			() =>
				started.abort(
					new DOMException("Model endpoint timed out.", "TimeoutError"),
				),
			120_000,
		);
		let response: Response;
		try {
			response = await transport(request, {
				redirect: "manual",
				signal: AbortSignal.any([request.signal, started.signal]),
			});
		} finally {
			clearTimeout(timer);
		}
		if (response.status >= 300 && response.status < 400) {
			await response.body?.cancel();
			throw new Error("Model endpoint redirect refused.");
		}
		return response;
	};
	return { fetch, close: async () => {} };
}

export function withEdgeModelEndpoints<T>(run: () => T): T {
	return withModelEndpointFactory(
		(baseUrl, userId) => edgeModelEndpointTransport(baseUrl, undefined, userId),
		run,
	);
}
