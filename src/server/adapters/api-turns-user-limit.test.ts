import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { modelConcurrencyLimits } from "./agent-capacity";
import { claimApiTurn } from "./api-turns";
import { LOCAL_DEVICE_COLUMNS_SQL } from "./test-local-device-columns";

const holder = vi.hoisted(() => ({ query: vi.fn(), exec: vi.fn() }));
vi.mock("./database", () => ({
	database: () => ({
		query: holder.query,
		connect: async () => ({ query: holder.exec, release: () => undefined }),
	}),
}));
vi.mock("./turn-start", () => ({ startQueuedTurnsDirectly: vi.fn() }));
vi.mock("../jobs/conversation-delivery", () => ({
	relayConversationDeliveriesOnce: vi.fn(),
}));
vi.mock("./background-job-dispatch", () => ({
	dispatchBackgroundJob: vi.fn(),
}));
vi.mock("./analytics", () => ({ captureServerAnalytics: vi.fn() }));
vi.mock("./turn-history-mirror", () => ({ mirrorTurnHistory: vi.fn() }));
vi.mock("./conversation-progress-wake", () => ({
	wakeConversationProgress: vi.fn(async () => undefined),
}));

let db: PGlite;
let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;

beforeEach(async () => {
	db = new PGlite();
	await db.exec(`
	 create table agent_task_command_receipt(parent_session_id uuid, request_id text);
	 create table api_turn(id uuid primary key, session_id uuid, user_id text, connection_id text,
	  connection_revision text, model_id text, state text, lease_id text, settings jsonb, failover jsonb,
	  items jsonb default '[]', executor text default 'durable-object', cancel_requested boolean default false,
	  heartbeat_at timestamptz, updated_at timestamptz default now(), created_at timestamptz default now());
	 create index api_turn_worker on api_turn(state,created_at);`);
	await db.exec(LOCAL_DEVICE_COLUMNS_SQL);
	holder.exec.mockImplementation(async (sql: string) => db.exec(sql));
});
afterEach(() => db.close());

const add = (user: string, state: "queued" | "running", ageSeconds = 0) =>
	db.query(
		"insert into api_turn(id,session_id,user_id,state,created_at) values($1,$2,$3,$4,now()-($5||' seconds')::interval)",
		[uuid(), uuid(), user, state, String(ageSeconds)],
	);
const claim = () =>
	claimApiTurn(25, 1000, "durable-object") as Promise<{
		user_id: string;
	} | null>;
const running = async (user: string) =>
	Number(
		(
			await db.query<{ n: string }>(
				"select count(*) n from api_turn where user_id=$1 and state='running'",
				[user],
			)
		).rows[0]?.n,
	);

it("defaults to 25 running turns per user and reads YTIMESY_USER_RUNNING_TURNS", () => {
	vi.unstubAllEnvs();
	expect(modelConcurrencyLimits().perUser).toBe(25);
	vi.stubEnv("YTIMESY_USER_RUNNING_TURNS", "10");
	expect(modelConcurrencyLimits().perUser).toBe(10);
	vi.unstubAllEnvs();
});

it("skips a user at 25 running turns, serves others, and resumes when a slot frees", async () => {
	for (let i = 0; i < 25; i += 1) await add("busy", "running");
	await add("busy", "queued", 100);
	await add("calm", "queued", 1);
	// The busy user's older queued turn waits; the other user's turn runs.
	expect((await claim())?.user_id).toBe("calm");
	expect(await claim()).toBeNull();
	expect(await running("busy")).toBe(25);
	// One of the busy user's turns ends: the queued turn is claimed (not starved).
	await db.exec(
		"update api_turn set state='completed' where id=(select id from api_turn where user_id='busy' and state='running' limit 1)",
	);
	expect((await claim())?.user_id).toBe("busy");
	expect(await running("busy")).toBe(25);
	expect(await claim()).toBeNull();
});

it("does not limit a user below 25 running turns", async () => {
	for (let i = 0; i < 24; i += 1) await add("alice", "running");
	await add("alice", "queued");
	expect((await claim())?.user_id).toBe("alice");
	expect(await running("alice")).toBe(25);
});
