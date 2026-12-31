import { expect, it } from "vitest";
import {
	isLocalServerRoute,
	localServerAddress,
	modelsWithinReach,
	parseLocalServerLogin,
} from "./local-model-server";
import { localRouteId } from "./local-route";

it("takes an address on this computer or network, however it is typed", () => {
	for (const [typed, url] of [
		["localhost:8080", "http://localhost:8080/v1"],
		["http://localhost:11434/v1/", "http://localhost:11434/v1"],
		["http://192.168.1.20:8000", "http://192.168.1.20:8000/v1"],
		[
			"https://studio.tail1234.ts.net/api/v1",
			"https://studio.tail1234.ts.net/api/v1",
		],
		["mac-studio.local:1234", "http://mac-studio.local:1234/v1"],
		["http://[::1]:8080/v1", "http://[::1]:8080/v1"],
	])
		expect(localServerAddress(typed as string), typed).toEqual({ url });
});

it("refuses an address on the internet, or no address", () => {
	for (const typed of [
		"https://api.openai.com/v1",
		"http://8.8.8.8/v1",
		"http://172.32.0.1",
		"https://localhost.evil.example/v1",
		"http://[2606:4700::1]/v1",
		"http://user:pw@localhost:1",
		"file:///etc/passwd",
		"",
	])
		expect(localServerAddress(typed), typed).toHaveProperty("problem");
	expect(
		parseLocalServerLogin('{"url":"https://api.openai.com/v1"}'),
	).toBeNull();
	expect(parseLocalServerLogin("sk-key")).toBeNull();
});

it("keeps an agent on a local model among local models", () => {
	const models = [
		{ id: "local/claude-code/claude-opus-5-6" },
		{ id: localRouteId("ollama", "qwen3:8b") },
		{ id: localRouteId("lm-studio", "openai/gpt-oss-20b") },
	];
	expect(isLocalServerRoute(models[1]?.id)).toBe(true);
	expect(modelsWithinReach(models, models[1]?.id)).toEqual(models.slice(1));
	expect(modelsWithinReach(models, models[0]?.id)).toEqual(models);
});
