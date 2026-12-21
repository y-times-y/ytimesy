import { describe, expect, it } from "vitest";
import { API_MODEL_LIST } from "../src/domain/api-model-list";
import { knownModelLimits } from "../src/domain/model-context-windows";
import {
	MODEL_TIERS,
	SUBSCRIPTION_MODEL_EQUIVALENTS,
} from "../src/domain/model-failover";
import {
	KNOWN_MODEL_PRICES,
	SCHEDULED_PRICE_CHANGES,
} from "../src/domain/model-pricing";
import {
	MODEL_REGISTRY,
	ROUTE_ONLY_MODELS,
} from "../src/domain/model-registry";

describe("the model registry (src/domain/model-registry.ts)", () => {
	it("names every model once", () => {
		const ids = [...MODEL_REGISTRY, ...ROUTE_ONLY_MODELS].map(
			(model) => model.openRouterId,
		);
		expect(new Set(ids).size).toBe(ids.length);
		const direct = MODEL_REGISTRY.flatMap((model) =>
			model.directId ? [`${model.author}:${model.directId}`] : [],
		);
		expect(new Set(direct).size).toBe(direct.length);
		const labels = MODEL_REGISTRY.map((model) => model.label);
		expect(new Set(labels).size).toBe(labels.length);
		const slugs = MODEL_REGISTRY.flatMap((model) => model.planSlug ?? []);
		expect(new Set(slugs).size).toBe(slugs.length);
	});

	it("gives every model a real window and sane prices", () => {
		for (const model of [...MODEL_REGISTRY, ...ROUTE_ONLY_MODELS]) {
			expect(model.contextWindow, model.openRouterId).toBeGreaterThan(100_000);
			if (!model.price) continue;
			expect(model.price.input, model.openRouterId).toBeGreaterThan(0);
			expect(model.price.output, model.openRouterId).toBeGreaterThanOrEqual(
				model.price.input,
			);
		}
	});

	it("keeps a maker's long-context tier and its price tier on the same threshold", () => {
		for (const model of MODEL_REGISTRY) {
			if (!model.longContext || !model.price) continue;
			expect(model.price.longContext?.aboveInputTokens, model.label).toBe(
				model.longContext.threshold,
			);
		}
	});

	it("orders each failover tier without ties", () => {
		for (const tier of ["frontier", "balanced", "fast"] as const) {
			const orders = MODEL_REGISTRY.flatMap((model) =>
				model.fallback?.tier === tier ? [model.fallback.order] : [],
			);
			expect(new Set(orders).size, tier).toBe(orders.length);
		}
	});

	it("is what every derived table is made of, with nothing added by hand", () => {
		expect(API_MODEL_LIST.map((model) => model.openRouterId)).toEqual(
			MODEL_REGISTRY.map((model) => model.openRouterId),
		);
		// The selector's entries carry no registry-only field.
		for (const model of API_MODEL_LIST)
			expect(Object.keys(model)).not.toEqual(expect.arrayContaining(["price"]));
		const all = [...MODEL_REGISTRY, ...ROUTE_ONLY_MODELS];
		expect(Object.keys(KNOWN_MODEL_PRICES).sort()).toEqual(
			all
				.filter((model) => model.price)
				.map((model) => model.openRouterId)
				.sort(),
		);
		expect(Object.keys(SCHEDULED_PRICE_CHANGES).sort()).toEqual(
			MODEL_REGISTRY.filter((model) => model.scheduledPrices)
				.map((model) => model.openRouterId)
				.sort(),
		);
		for (const model of all)
			expect(knownModelLimits(model.openRouterId), model.openRouterId).toEqual({
				contextWindow: model.contextWindow,
				imageInput: model.imageInput,
			});
		expect(Object.values(MODEL_TIERS).flat().sort()).toEqual(
			MODEL_REGISTRY.filter((model) => model.fallback)
				.map((model) => model.openRouterId)
				.sort(),
		);
		expect(SUBSCRIPTION_MODEL_EQUIVALENTS).toEqual(
			Object.fromEntries(
				MODEL_REGISTRY.filter((model) => model.planSlug).map((model) => [
					model.planSlug,
					model.openRouterId,
				]),
			),
		);
	});

	it("keeps the failover order that was tuned by hand", () => {
		expect(MODEL_TIERS.frontier.slice(0, 3)).toEqual([
			"openai/gpt-6.2-sol",
			"openai/gpt-6.1-sol",
			"anthropic/claude-opus-5.5",
		]);
		expect(MODEL_TIERS.fast[0]).toBe("openai/gpt-6-luna");
	});

	it("lists Claude 5.6 beside 5.5 without moving the 5.5 order", () => {
		const frontier = MODEL_TIERS.frontier;
		const balanced = MODEL_TIERS.balanced;
		expect(frontier).toContain("anthropic/claude-opus-5.6");
		expect(balanced).toContain("anthropic/claude-sonnet-5.6");
		expect(frontier.indexOf("anthropic/claude-opus-5.6")).toBeGreaterThan(
			frontier.indexOf("anthropic/claude-opus-5.5"),
		);
		expect(balanced.indexOf("anthropic/claude-sonnet-5.6")).toBeGreaterThan(
			balanced.indexOf("anthropic/claude-sonnet-5.5"),
		);
	});
});
