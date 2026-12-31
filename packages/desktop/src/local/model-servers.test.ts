import { expect, it, vi } from "vitest";
import { createModelServers } from "./model-servers";

/** The parts of the app's store this uses, in memory. */
function setup(answers: Record<string, unknown>) {
	const keys: Record<string, string> = {};
	const up = new Set(Object.keys(answers));
	const fetch = vi.fn(async (input: unknown) => {
		const url = String(input);
		if (!up.has(url)) throw new TypeError("fetch failed");
		return Response.json(answers[url]);
	});
	const setPlanModels = vi.fn();
	let now = 0;
	const servers = createModelServers({
		store: {
			keys: () => keys,
			setKey: async (provider: string, key: string | null) => {
				if (key) keys[provider] = key;
				else delete keys[provider];
			},
			setPlanModels,
		} as never,
		fetch: fetch as unknown as typeof globalThis.fetch,
		now: () => now,
	});
	return { servers, keys, up, fetch, pass: (ms: number) => (now += ms) };
}
const TAGS = "http://127.0.0.1:11434/api/tags";
const OLLAMA = {
	[TAGS]: { models: [{ name: "qwen3:8b", capabilities: ["tools"] }] },
};

it("finds Ollama where it listens, and drops it once it stopped", async () => {
	const { servers, up, fetch, pass } = setup(OLLAMA);
	expect(servers.providers()).toEqual([]);
	expect(await servers.look()).toBe(true);
	expect(servers.providers()).toEqual(["ollama"]);
	expect(servers.state()).toMatchObject([
		{ server: "ollama", running: true, models: 1 },
	]);
	up.delete(TAGS);
	const asked = fetch.mock.calls.length;
	expect(await servers.lookAgain()).toBe(false);
	expect(fetch.mock.calls.length, "not at every click").toBe(asked);
	pass(20_000);
	expect(await servers.lookAgain()).toBe(true);
	expect(servers.providers()).toEqual([]);
	// A turn can still open it, to say it is not running.
	expect(servers.logins()).toHaveProperty("ollama");
});

it("keeps a named server only once it answers with a model", async () => {
	const { servers, keys } = setup({
		"http://localhost:8080/v1/models": { data: [{ id: "org/coder" }] },
		"http://localhost:9090/v1/models": { data: [] },
	});
	await expect(
		servers.save({ url: "https://api.openai.com/v1" }),
	).rejects.toThrow("on this computer or your own network");
	await expect(servers.save({ url: "localhost:7070" })).rejects.toThrow(
		"Nothing answered at http://localhost:7070/v1",
	);
	await expect(servers.save({ url: "localhost:9090" })).rejects.toThrow(
		"lists no models",
	);
	expect(keys).toEqual({});
	await servers.save({ url: "localhost:8080", key: "secret" });
	expect(servers.providers()).toEqual(["local-server"]);
	expect(JSON.parse(keys["local-server"] ?? "")).toEqual({
		url: "http://localhost:8080/v1",
		key: "secret",
	});
	// The key is never part of what the page is shown.
	expect(JSON.stringify(servers.state())).not.toContain("secret");
	await servers.save(null);
	expect(servers.providers()).toEqual([]);
});
