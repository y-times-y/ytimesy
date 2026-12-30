import { Effect } from "effect";
import { expect, it } from "vitest";
import {
	ModelConnectionProblem,
	modelConnectionProblem,
	modelListProblem,
} from "./model-connection-problem";

it("finds the person's reason through an Effect, and keeps anything else private", async () => {
	const thrown = async (error: unknown) =>
		Effect.runPromise(
			Effect.tryPromise(async () => {
				throw error;
			}),
		).then(
			() => null,
			(failure: unknown) => modelConnectionProblem(failure),
		);
	expect(await thrown(new ModelConnectionProblem("No model list."))).toBe(
		"No model list.",
	);
	expect(await thrown(new Error("sk-secret at 10.0.0.1"))).toBeNull();
	expect(modelConnectionProblem("text")).toBeNull();
});

it("says what the endpoint answered", () => {
	expect(modelListProblem(401, "gateway.example")).toContain(
		"refused this API key",
	);
	expect(modelListProblem(404, "gateway.example")).toContain("/v1");
	expect(modelListProblem(500, "gateway.example")).toContain("HTTP 500");
});
