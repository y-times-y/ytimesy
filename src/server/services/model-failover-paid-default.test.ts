import { beforeEach, expect, it, vi } from "vitest";
import { subscriptionTurnRevision } from "#/domain/subscription-turn";
import { planModelFailover } from "./model-failover";

// A person who never opened the failover settings: a spent plan moves to
// another plan by itself, but their API key is never spent without asking.

const GATEWAY = "11111111-1111-4111-8111-111111111111";
const PLAN = "22222222-2222-4222-8222-222222222222";
const mocks = vi.hoisted(() => ({
	saved: [] as object[],
	connections: [] as object[],
	remembered: [] as unknown[][],
}));
vi.mock("../adapters/model-refusals", () => ({
	rememberModelRefusal: async (...args: unknown[]) => {
		mocks.remembered.push(args);
	},
}));
vi.mock("../adapters/database", () => ({
	database: () => ({
		query: async (sql: string) => ({
			rows: sql.includes("from model_failover_preference") ? mocks.saved : [],
		}),
	}),
}));
vi.mock("../auth/codex-managed-auth", () => ({
	hasManagedCodexAuth: async () => true,
}));
vi.mock("../adapters/codex-subscription", () => ({
	codexSubscriptionCatalog: async () => [],
}));
vi.mock("../adapters/browse-models", () => ({ browseModels: async () => [] }));
vi.mock("../adapters/model-connections", () => ({
	listModelConnections: async () => mocks.connections,
}));

const model = {
	id: "openai/gpt-6.1-sol",
	label: "openai/gpt-6.1-sol",
	toolStreamingVerified: true,
};
const paidKey = {
	id: GATEWAY,
	provider: "openrouter",
	label: "OpenRouter",
	baseUrl: "https://openrouter.ai/api/v1",
	revision: "or-rev",
	models: [model],
};
const otherPlan = {
	id: PLAN,
	provider: "compatible",
	label: "SuperGrok",
	baseUrl: "https://api.x.ai/v1",
	revision: "sg-rev",
	models: [{ id: "grok-4.7", label: "Grok 4.7", toolStreamingVerified: true }],
	subscription: { provider: "xai", status: "ready" },
};
const spentPlan = (child = false) =>
	planModelFailover({
		turn: {
			id: "t1",
			session_id: "s1",
			user_id: "someone",
			connection_id: null,
			connection_revision: subscriptionTurnRevision("high", false),
			model_id: "gpt-6.1-sol",
			settings: {},
			failover: null,
		} as never,
		reason: "usage-limit",
		evaluation: false,
		child,
		allowCustom: true,
	}).then(({ decision }) => decision);

beforeEach(() => {
	mocks.saved = [];
	mocks.remembered = [];
	mocks.connections = [paidKey];
});

it("asks before a spent plan moves to a paid key", async () => {
	expect(await spentPlan()).toMatchObject({
		kind: "ask",
		candidate: { connectionKey: GATEWAY, paid: true },
	});
});

it("never spends the key for a helper, which has nobody to ask", async () => {
	expect(await spentPlan(true)).toEqual({ kind: "stop" });
});

it("moves to another plan by itself, before any paid key", async () => {
	mocks.connections = [paidKey, otherPlan];
	expect(await spentPlan()).toMatchObject({
		kind: "switch",
		candidate: { connectionKey: PLAN, paid: false },
	});
});

it("keeps the choice of a person who saved one", async () => {
	mocks.saved = [
		{ enabled: true, ask_before_paid: false, connection_order: [] },
	];
	expect(await spentPlan()).toMatchObject({
		kind: "switch",
		candidate: { connectionKey: GATEWAY, paid: true },
	});
});

// Grok answered "your limit for this model is 0" a while ago (2027-01-01): a
// turn is not sent there again just to be refused.
it("passes over a model the plan was refused for, and asks before the paid key at once", async () => {
	mocks.connections = [paidKey, { ...otherPlan, refusedModels: ["grok-4.7"] }];
	expect(await spentPlan()).toMatchObject({
		kind: "ask",
		candidate: { connectionKey: GATEWAY, paid: true },
	});
	expect(mocks.remembered).toEqual([]);
});

it("still uses the connection's other models", async () => {
	const opus = "anthropic/claude-opus-5.5";
	mocks.connections = [
		{
			...paidKey,
			models: [model, { ...model, id: opus, label: opus }],
			refusedModels: [model.id],
		},
	];
	expect(await spentPlan()).toMatchObject({
		candidate: { connectionKey: GATEWAY, route: { modelId: opus } },
	});
});

it("remembers the refusal, with failover on or off", async () => {
	const refusedTurn = () =>
		planModelFailover({
			turn: {
				id: "t1",
				session_id: "s1",
				user_id: "someone",
				connection_id: PLAN,
				connection_revision: "sg-rev",
				model_id: "grok-4.7",
				settings: {},
				failover: null,
			} as never,
			reason: "no-allowance",
			evaluation: false,
			child: false,
			allowCustom: true,
		});
	mocks.connections = [paidKey, otherPlan];
	await refusedTurn();
	mocks.saved = [
		{ enabled: false, ask_before_paid: true, connection_order: [] },
	];
	await refusedTurn();
	const entry = [
		"someone",
		{ connectionId: PLAN, connectionRevision: "sg-rev", modelId: "grok-4.7" },
	];
	expect(mocks.remembered).toEqual([entry, entry]);
});
