import { expect, it } from "vitest";
import { customEndpointProblem } from "./custom-model-endpoint";
import { REFUSED_ENDPOINTS } from "./custom-model-endpoint-cases";
import { modelConnectionInput } from "./model-connection";

it.each(REFUSED_ENDPOINTS)("refuses %s and says why", (address, why) => {
	expect(customEndpointProblem(address)).toBe(why);
	const saved = modelConnectionInput.safeParse({
		provider: "compatible",
		label: "Mine",
		apiKey: "sk-test-key",
		baseUrl: address,
	});
	expect(saved.success).toBe(false);
	expect(saved.error?.issues[0]?.message).toBe(why);
});

it.each([
	"https://ai-gateway.example.com/v1",
	"https://api.together.example/v1/",
	"https://my-gateway.someone.workers.dev/v1",
	"https://notytimesy.com/v1",
	"https://ytimesy.com.example.org/v1",
	"https://xn--bcher-kva.example/v1",
])("takes the public address %s", (address) => {
	expect(customEndpointProblem(address)).toBeNull();
});
