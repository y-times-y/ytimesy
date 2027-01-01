import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MODEL_REFUSAL_MS } from "#/domain/model-refusals";

const holder = vi.hoisted(() => {
	process.env.BETTER_AUTH_SECRET = "b".repeat(40);
	process.env.TOKEN_VAULT_KEY = "v".repeat(40);
	process.env.YTIMESY_XAI_SUBSCRIPTION_ENABLED = "1";
	return { query: vi.fn() };
});
vi.mock("./database", () => ({ database: () => holder }));

import { grokPlanUsageForPicker } from "../auth/xai-plan-usage";
import { saveXaiSubscription } from "../auth/xai-subscription";
import {
	listModelConnections,
	loadModelConnection,
	saveModelConnection,
} from "./model-connections";
import {
	forgetModelRefusal,
	forgettingModelRefusal,
	rememberModelRefusal,
} from "./model-refusals";

let db: PGlite;
let plan: string;
let revision: string;
const KEY = "11111111-1111-4111-8111-111111111111";

beforeEach(async () => {
	db = new PGlite();
	await db.exec(`
	 create table model_connection(id text primary key,user_id text not null,provider text,
	   label text,base_url text,sealed_credential text,models jsonb,revision text,
	   kind text not null default 'key',status text not null default 'ready',
	   created_at timestamptz not null default now(),updated_at timestamptz not null default now(),
	   plan_usage jsonb check (plan_usage is null or (jsonb_typeof(plan_usage) = 'object' and pg_column_size(plan_usage) <= 2048)),
	   plan_usage_at timestamptz,limited_until timestamptz,
	   account_id uuid not null default gen_random_uuid());`);
	holder.query.mockImplementation(async (sql: string, values: unknown[]) =>
		db.query(sql, values),
	);
	plan = await saveXaiSubscription(
		holder as never,
		"u1",
		{ access_token: "a".repeat(40), refresh_token: "r", expires_in: 3600 },
		[],
	);
	revision = (await loadModelConnection("u1", plan))?.revision as string;
});
afterEach(async () => {
	vi.restoreAllMocks();
	await db.close();
});

const remember = (modelId: string, over: object = {}) =>
	rememberModelRefusal("u1", {
		connectionId: plan,
		connectionRevision: revision,
		modelId,
		...over,
	});
const refused = async (id = plan) =>
	(await loadModelConnection("u1", id))?.refusedModels;
const stored = async () =>
	(
		await db.query<{ plan_usage: Record<string, unknown> }>(
			"select plan_usage from model_connection where id=$1",
			[plan],
		)
	).rows[0]?.plan_usage;
const age = (modelId: string) =>
	db.query(
		"update model_connection set plan_usage=jsonb_set(plan_usage,array['modelRefusals',$1],to_jsonb($2::bigint))",
		[modelId, Date.now() - 1],
	);

it("remembers a refused model on its connection for an hour, and only that model", async () => {
	expect(await refused()).toBeUndefined();
	await remember("grok-4.7");
	expect(await refused()).toEqual(["grok-4.7"]);
	expect((await listModelConnections("u1"))[0]?.refusedModels).toEqual([
		"grok-4.7",
	]);
	const until = (
		(await stored())?.modelRefusals as Record<string, number> | undefined
	)?.["grok-4.7"] as number;
	expect(Math.abs(until - Date.now() - MODEL_REFUSAL_MS)).toBeLessThan(10_000);
	await age("grok-4.7");
	expect(await refused()).toBeUndefined();
});

it("leaves another person's connection, and one replaced meanwhile, alone", async () => {
	await rememberModelRefusal("someone-else", {
		connectionId: plan,
		connectionRevision: revision,
		modelId: "grok-4.7",
	});
	await remember("grok-4.7", { connectionRevision: "an older sign-in" });
	expect(await refused()).toBeUndefined();
});

it("a success clears that model at once and no other", async () => {
	await remember("grok-4.7");
	await remember("grok-4.6");
	await forgetModelRefusal("u1", plan, "grok-4.7");
	expect(await refused()).toEqual(["grok-4.6"]);
});

it("signing in again clears it, and so does replacing a key", async () => {
	await remember("grok-4.7");
	await saveXaiSubscription(
		holder as never,
		"u1",
		{ access_token: "b".repeat(40), refresh_token: "r", expires_in: 3600 },
		[],
	);
	expect(await refused()).toBeUndefined();

	const key = {
		id: KEY,
		provider: "openrouter" as const,
		label: "OpenRouter",
		baseUrl: "https://openrouter.ai/api/v1",
		models: [],
		sealedCredential: "sealed",
	};
	await saveModelConnection("u1", key, false);
	await rememberModelRefusal("u1", {
		connectionId: KEY,
		connectionRevision: (await loadModelConnection("u1", KEY))
			?.revision as string,
		modelId: "x-ai/grok-4.7",
	});
	expect(await refused(KEY)).toEqual(["x-ai/grok-4.7"]);
	await saveModelConnection("u1", key, true);
	expect(await refused(KEY)).toBeUndefined();
});

it("the plan's usage reading keeps it, and a refusal makes xAI's model list due again", async () => {
	await db.query("update model_connection set plan_usage=$1::jsonb", [
		JSON.stringify({ grokModels: { checkedAt: Date.now() } }),
	]);
	await remember("grok-4.7");
	expect((await stored())?.grokModels).toEqual({ checkedAt: 0 });
	const urls: string[] = [];
	await grokPlanUsageForPicker("u1", {
		fetch: (async (url: RequestInfo | URL) => {
			urls.push(String(url));
			return String(url).includes("billing")
				? Response.json({
						config: {
							currentPeriod: {
								type: "USAGE_PERIOD_TYPE_WEEKLY",
								start: "2026-10-27T17:39:52.407040+00:00",
								end: "2999-11-03T17:39:52.407040+00:00",
							},
							creditUsagePercent: 10,
						},
					})
				: Response.json({ data: [{ id: "grok-4.6" }] });
		}) as typeof fetch,
	});
	expect(urls.some((url) => url.endsWith("/models"))).toBe(true);
	expect((await stored())?.windows).toBeDefined();
	expect(await refused()).toEqual(["grok-4.7"]);
});

it("stays within the column's size however full it is, keeping the newest refusals", async () => {
	// A list near the limit: it gives way, and is read from xAI again.
	const models = Array.from({ length: 60 }, () => ({
		id: crypto.randomUUID(),
	}));
	let count = models.length;
	for (;;) {
		try {
			await db.query("update model_connection set plan_usage=$1::jsonb", [
				JSON.stringify({
					grokModels: { checkedAt: 5, models: models.slice(0, count) },
				}),
			]);
			break;
		} catch {
			count -= 1;
		}
	}
	for (let index = 0; index < 9; index += 1)
		await remember(`model-${index}-${"x".repeat(80)}`);
	const kept = await refused();
	expect(kept?.length).toBeGreaterThan(1);
	expect(kept?.some((id) => id.startsWith("model-8-"))).toBe(true);
	expect(kept?.some((id) => id.startsWith("model-0-"))).toBe(false);
});

it("never fails the turn when it cannot be saved", async () => {
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	holder.query.mockRejectedValue(new Error("database down"));
	await expect(remember("grok-4.7")).resolves.toBeUndefined();
	await expect(
		forgetModelRefusal("u1", plan, "grok-4.7"),
	).resolves.toBeUndefined();
});

it("a request that works clears it; a refused one, or a model never refused, writes nothing", async () => {
	await remember("grok-4.7");
	const connection = { id: plan, refusedModels: ["grok-4.7"] };
	const answering = (status: number) =>
		vi.fn<typeof fetch>(async () => new Response("{}", { status }));
	const failing = forgettingModelRefusal(
		"u1",
		connection,
		"grok-4.7",
		answering(429),
	);
	await failing("https://api.x.ai/v1/chat/completions");
	expect(await refused()).toEqual(["grok-4.7"]);
	const plain = answering(200);
	expect(forgettingModelRefusal("u1", connection, "grok-4.6", plain)).toBe(
		plain,
	);
	await forgettingModelRefusal(
		"u1",
		connection,
		"grok-4.7",
		answering(200),
	)("https://api.x.ai/v1/chat/completions");
	expect(await refused()).toBeUndefined();
});
