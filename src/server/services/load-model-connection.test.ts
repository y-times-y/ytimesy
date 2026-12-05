import { beforeEach, describe, expect, it, vi } from "vitest";

const saved: { input: Record<string, unknown>; replacing: boolean }[] = [];
const transports: string[] = [];
const discovered: Record<string, unknown>[] = [];
let catalog: { id: string; label: string; toolStreamingVerified: boolean }[] =
	[];

vi.mock("#/server/adapters/model-connections", () => ({
	saveModelConnection: async (
		_userId: string,
		input: Record<string, unknown>,
		replacing: boolean,
	) => void saved.push({ input, replacing }),
}));
vi.mock("#/server/adapters/model-endpoint", () => ({
	modelEndpointTransport: (baseUrl: string) => {
		transports.push(baseUrl);
		return { fetch: globalThis.fetch, close: async () => {} };
	},
}));
vi.mock("#/server/adapters/model-catalog", () => ({
	discoverConnectionModels: async (input: Record<string, unknown>) => {
		discovered.push(input);
		return catalog;
	},
}));
vi.mock("#/server/auth/token-vault", () => ({
	seal: async (value: string) => `sealed:${value.length}`,
}));

import { connectAnthropicEndpoint } from "./load-model-connection";

beforeEach(() => {
	saved.length = 0;
	transports.length = 0;
	discovered.length = 0;
	catalog = [
		{ id: "claude-haiku-5-5", label: "Haiku", toolStreamingVerified: false },
	];
});

describe("connectAnthropicEndpoint", () => {
	it("stores an Anthropic connection at the endpoint, reading its catalog through the public-address guard", async () => {
		await connectAnthropicEndpoint("u1", {
			label: "Test account model",
			apiKey: "fake-key-1234",
			baseUrl: "https://fake.example.com/v1/",
		});
		expect(transports).toEqual(["https://fake.example.com/v1"]);
		expect(discovered[0]).toMatchObject({
			provider: "anthropic",
			baseUrl: "https://fake.example.com/v1",
		});
		expect(saved).toHaveLength(1);
		expect(saved[0]?.replacing).toBe(false);
		expect(saved[0]?.input).toMatchObject({
			provider: "anthropic",
			baseUrl: "https://fake.example.com/v1",
			label: "Test account model",
		});
		// The key is sealed, never stored as given.
		expect(JSON.stringify(saved[0]?.input)).not.toContain("fake-key-1234");
	});

	it("re-points an existing connection in place when given its id", async () => {
		await connectAnthropicEndpoint("u1", {
			label: "Test account model",
			apiKey: "fake-key-1234",
			baseUrl: "https://fake.example.com/v1",
			id: "c1",
		});
		expect(saved[0]?.replacing).toBe(true);
		expect(saved[0]?.input.id).toBe("c1");
	});

	it("refuses a URL that is not public https, before any network or write", async () => {
		await expect(
			connectAnthropicEndpoint("u1", {
				label: "x",
				apiKey: "fake-key-1234",
				baseUrl: "http://fake.example.com/v1",
			}),
		).rejects.toThrow();
		expect(transports).toHaveLength(0);
		expect(saved).toHaveLength(0);
	});

	it("saves nothing when the endpoint lists no models", async () => {
		catalog = [];
		await expect(
			connectAnthropicEndpoint("u1", {
				label: "x",
				apiKey: "fake-key-1234",
				baseUrl: "https://fake.example.com/v1",
			}),
		).rejects.toThrow("no models");
		expect(saved).toHaveLength(0);
	});
});
