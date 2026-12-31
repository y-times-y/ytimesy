import { expect, it, vi } from "vitest";
import { UnsupportedEdgeModelEndpoint } from "../src/domain/api-turn-failure";
import { modelEndpointTransport } from "../src/server/adapters/model-endpoint";
import {
	edgeModelEndpointTransport,
	withEdgeModelEndpoints,
} from "../src/server/edge/model-endpoint";

const FAKE = "https://ytimesy-fake-model.example.workers.dev";

it("lets a flagged load user reach the load-test fake model origin, and nobody else", async () => {
	const fetch = vi
		.fn<typeof globalThis.fetch>()
		.mockResolvedValue(new Response("{}"));
	const open = (base: string, user: string | undefined) =>
		edgeModelEndpointTransport(base, fetch, user, FAKE);
	const transport = open(`${FAKE}/v1`, "ytimesy-load-007");
	await transport.fetch(`${FAKE}/v1/messages`, { method: "POST" });
	expect(fetch).toHaveBeenCalledOnce();
	// Another of our Workers, even for a load user.
	expect(() =>
		open("https://ytimesy-other.example.workers.dev/v1", "ytimesy-load-007"),
	).toThrow(UnsupportedEdgeModelEndpoint);
	// A real user, or no user, at the matching origin.
	expect(() => open(`${FAKE}/v1`, "user-123")).toThrow(
		UnsupportedEdgeModelEndpoint,
	);
	expect(() => open(`${FAKE}/v1`, undefined)).toThrow(
		UnsupportedEdgeModelEndpoint,
	);
});

it("refuses the fake model origin when the setting is unset or blank", () => {
	for (const setting of [undefined, "", "  "])
		expect(() =>
			edgeModelEndpointTransport(
				`${FAKE}/v1`,
				undefined,
				"ytimesy-load-007",
				setting,
			),
		).toThrow(UnsupportedEdgeModelEndpoint);
});

it("still confines a permitted load user's requests to the fake model origin", async () => {
	const fetch = vi.fn<typeof globalThis.fetch>();
	const transport = edgeModelEndpointTransport(
		`${FAKE}/v1`,
		fetch,
		"ytimesy-load-007",
		FAKE,
	);
	await expect(
		transport.fetch("https://evil.example/v1/messages", { method: "POST" }),
	).rejects.toThrow("origin or API path changed");
	expect(fetch).not.toHaveBeenCalled();
});

it("hands the turn's user to the edge transport through the request-scoped factory", () => {
	vi.stubEnv("YTIMESY_LOAD_MODEL_ORIGIN", FAKE);
	try {
		withEdgeModelEndpoints(() => {
			expect(() =>
				modelEndpointTransport(`${FAKE}/v1`, "ytimesy-load-007"),
			).not.toThrow();
			expect(() => modelEndpointTransport(`${FAKE}/v1`, "user-1")).toThrow(
				UnsupportedEdgeModelEndpoint,
			);
			expect(() => modelEndpointTransport(`${FAKE}/v1`)).toThrow(
				UnsupportedEdgeModelEndpoint,
			);
		});
	} finally {
		vi.unstubAllEnvs();
	}
});
