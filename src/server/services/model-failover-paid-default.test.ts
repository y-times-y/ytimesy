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
