import { describe, expect, it } from "vitest";
import { apiFailoverConnections } from "#/server/services/model-failover";
import {
	API_MODEL_LIST,
	isLimitedAccessModel,
	OFFERED_API_MODELS,
} from "./api-model-list";
import { listedModelDisplayName, preferredListedModelId } from "./listed-model";
import { localModelOptions, localRouteId } from "./local-route";
import { localSections } from "./local-sections";
import {
	apiModelReasoning,
	availableConnectionModels,
	connectionModels,
	type PublicModelConnection,
} from "./model-connection";
import { closestModels, MODEL_TIERS } from "./model-failover";
import { KNOWN_MODEL_PRICES } from "./model-pricing";
import { keyProviderChoices } from "./provider-access";
import {
	catalogXaiModels,
	grokPlanModels,
	xaiForbiddenVerdict,
	xaiSubscriptionModels,
} from "./xai-subscription";

const XAI = "https://api.x.ai/v1";
const listed = (...ids: string[]) =>
	ids.map((id) => ({ id, label: id, toolStreamingVerified: false }));
const grok = (
	models: string[],
	plan = true,
	id = "11111111-1111-4111-8111-111111111111",
): PublicModelConnection => ({
	id,
	provider: "compatible",
	label: "Grok plan",
	baseUrl: XAI,
	revision: "r",
	models: listed(...models),
	...(plan ? { subscription: { provider: "xai", status: "ready" } } : {}),
});
const ids = (connection: PublicModelConnection) =>
	connectionModels(connection, []).map((model) => model.id);

describe("Grok 5 Beta is shown only to an account whose own list names it", () => {
	it("on the Grok plan and on a direct xAI key", () => {
		for (const plan of [true, false]) {
			expect(ids(grok(["grok-4.7", "grok-5-beta"], plan))).toContain(
				"grok-5-beta",
			);
			expect(ids(grok(["grok-4.7", "grok-4.6"], plan))).toEqual([
				"grok-4.7",
				"grok-4.6",
			]);
		}
	});

	it("never through the fallback used when xAI's list can't be read", () => {
		expect(catalogXaiModels().map((model) => model.id)).not.toContain(
			"grok-5-beta",
		);
		for (const answer of [null, [], listed("something-else")])
			expect(
				xaiSubscriptionModels(answer).map((model) => model.id),
			).not.toContain("grok-5-beta");
		// A list that names it is the account's own, even alone.
		expect(xaiSubscriptionModels(listed("grok-5-beta"))).toHaveLength(1);
	});

	it("never through OpenRouter's public catalog alone", () => {
		const gateway: PublicModelConnection = {
			...grok([], false),
			provider: "openrouter",
			baseUrl: "https://openrouter.ai/api/v1",
		};
		const browsed = [{ id: "x-ai/grok-5-beta" }, { id: "x-ai/grok-4.7" }];
		expect(
			connectionModels(
				gateway,
				browsed as unknown as Parameters<typeof connectionModels>[1],
			).map((model) => model.id),
		).toEqual(["x-ai/grok-4.7"]);
	});

	it("never on a computer, in the list to unlock, or in the key hints", () => {
		expect(
			localModelOptions(["xai", "openrouter"]).map((model) => model.id),
		).not.toContain(localRouteId("xai", "grok-5-beta"));
		expect(
			localModelOptions(["openrouter"]).some((model) =>
				model.id.includes("grok-5-beta"),
			),
		).toBe(false);
		expect(OFFERED_API_MODELS.map((model) => model.label)).not.toContain(
			"Grok 5 Beta",
		);
		expect(
			localSections([]).flatMap((section) =>
				section.rows.map((row) => row.label),
			),
		).not.toContain("Grok 5 Beta");
		expect(
			keyProviderChoices()
				.map((choice) => choice.hint)
				.join(" "),
		).not.toContain("Grok 5");
	});

	it("is never the default while another model is there", () => {
		const routes = availableConnectionModels(
			[grok(["grok-5-beta", "grok-4.7"])],
			[],
		);
		expect(routes[0]?.id).toContain("grok-5-beta");
		expect(preferredListedModelId(routes)).toMatch(/grok-4\.7$/);
		const beta = routes[0]?.id ?? "";
		expect(preferredListedModelId(routes, { lastUsedId: beta })).toBe(beta);
	});

	it("is never a stand-in for another model", () => {
		expect(Object.values(MODEL_TIERS).flat()).not.toContain("x-ai/grok-5-beta");
		for (const model of API_MODEL_LIST)
			expect(closestModels(model.openRouterId)).not.toContain(
				"x-ai/grok-5-beta",
			);
		// And nothing stands in for it on its own.
		expect(closestModels("x-ai/grok-5-beta")).toEqual([]);
		expect(
			apiFailoverConnections([grok(["grok-4.7"])], [])[0]?.models.map(
				(model) => model.id,
			),
		).toEqual(["grok-4.7"]);
	});

	it("keeps its name in a chat that used it", () => {
		expect(listedModelDisplayName("api/x/grok-5-beta")).not.toBe("");
		expect(listedModelDisplayName("grok-5-beta")).toBe("Grok 5 Beta");
		expect(isLimitedAccessModel("local/xai/grok-5-beta")).toBe(true);
		expect(isLimitedAccessModel("local/xai/grok-4.7")).toBe(false);
	});
});

describe("Grok 5 Beta's settings, as xAI documents them", () => {
	it("offers low, medium, high and max, medium by default, and no xhigh", () => {
		const reasoning = apiModelReasoning("compatible", "grok-5-beta", XAI);
		expect(reasoning?.levels.map((level) => level.id)).toEqual([
			"low",
			"medium",
			"high",
			"max",
		]);
		expect(reasoning?.defaultLevelId).toBe("medium");
		expect(
			apiModelReasoning("compatible", "grok-4.7", XAI)?.defaultLevelId,
		).toBe("high");
	});

	it("has its window, price and price tier", () => {
		expect(KNOWN_MODEL_PRICES["x-ai/grok-5-beta"]).toEqual({
			input: 1,
			output: 3,
			cacheRead: 0.1,
			longContext: {
				aboveInputTokens: 256_000,
				input: 2,
				output: 6,
				cacheRead: 0.2,
			},
		});
		const [route] = availableConnectionModels(
			[grok(["grok-5-beta"], false)],
			[],
		);
		expect(route?.contextWindow).toMatchObject({
			standard: 576_000,
			alternate: 256_000,
		});
		expect(route?.speeds).toBeUndefined();
	});
});

describe("a 403 that refuses one model", () => {
	it("is read as the model's, not the plan's", () => {
		for (const error of [
			"The model grok-5-beta does not exist or your team does not have access to it.",
			"Your team does not have access to model grok-5-beta.",
			"You don't have access to grok-5-beta",
			"Access to grok-5-beta is limited to selected teams.",
			"Model grok-5-beta is not available on your plan.",
		])
			expect(xaiForbiddenVerdict(JSON.stringify({ error })), error).toBe(
				"model-refused",
			);
	});

	it("leaves a spent plan and a refused plan as they were read before", () => {
		const permission =
			"The caller does not have permission to execute the specified operation";
		expect(
			xaiForbiddenVerdict(
				JSON.stringify({
					code: permission,
					error:
						"You have either run out of available resources or do not have an active Grok subscription.",
				}),
			),
		).toBe("usage-limit");
		expect(
			xaiForbiddenVerdict(
				JSON.stringify({
					code: permission,
					error: "You have run out of credits for model grok-4.7",
				}),
			),
		).toBe("usage-limit");
		expect(
			xaiForbiddenVerdict(
				JSON.stringify({ error: "No active Grok subscription" }),
			),
		).toBe("not-eligible");
	});
});

describe("Grok on a computer", () => {
	const options = (own?: string[]) =>
		localModelOptions(["xai"], own ? { xai: listed(...own) } : {}).map(
			(model) => model.id,
		);
	const route = (id: string) => localRouteId("xai", id);

	it("lists what that login's own account has, and the built-in list until it is read", () => {
		expect(options(["grok-4.7", "grok-5-beta"])).toEqual([
			route("grok-5-beta"),
			route("grok-4.7"),
			route("grok-4.6"),
		]);
		// A model open to everyone is there even when xAI's list lacks it.
		expect(options(["grok-4.7"])).toEqual([
			route("grok-4.7"),
			route("grok-4.6"),
		]);
		expect(options()).toEqual([route("grok-4.7"), route("grok-4.6")]);
		// xAI's other models (images, video) are not ours to list.
		expect(options(["grok-4.7", "grok-imagine"])).not.toContain(
			route("grok-imagine"),
		);
		const rows = localSections(
			localModelOptions(["xai"], { xai: listed("grok-5-beta") }),
		).flatMap((section) => section.rows);
		expect(rows.find((row) => row.label === "Grok 5 Beta")).toMatchObject({
			route: route("grok-5-beta"),
			via: "xai",
		});
	});
});

describe("what a connected Grok plan offers when its list is read", () => {
	const offered = (saved: string[], list = API_MODEL_LIST) =>
		grokPlanModels(listed(...saved), list).map((model) => model.id);

	it("has a new Grok model open to everyone as soon as we add it, whatever xAI listed at sign-in", () => {
		const added = [
			...API_MODEL_LIST,
			{
				author: "x-ai",
				label: "Grok 9.1",
				openRouterId: "x-ai/grok-9.1",
				directId: "grok-9.1",
			},
		];
		expect(offered(["grok-4.6"], added)).toEqual(
			expect.arrayContaining(["grok-4.6", "grok-4.7", "grok-9.1"]),
		);
		expect(offered([], added)).toContain("grok-9.1");
	});

	it("has a limited-access model only when the account's own list names it", () => {
		expect(offered(["grok-4.7"])).not.toContain("grok-5-beta");
		expect(offered([])).not.toContain("grok-5-beta");
		expect(offered(["grok-4.7", "grok-5-beta"])).toContain("grok-5-beta");
	});

	it("has it for everyone once its one mark is removed", () => {
		const opened = API_MODEL_LIST.map(
			({ limitedAccess: _, ...model }) => model,
		);
		expect(offered(["grok-4.7"], opened)).toContain("grok-5-beta");
	});

	it("lists each model once and keeps what was saved about it", () => {
		const saved = [
			{
				id: "grok-4.7",
				label: "from xAI",
				toolStreamingVerified: true,
				contextWindow: 123_456,
			},
		];
		const models = grokPlanModels(saved);
		expect(models.filter((model) => model.id === "grok-4.7")).toEqual(saved);
	});
});
