import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import {
	CREW_BUSY_RECHECK_MS,
	type CrewNote,
	wakeRetryDelayMs,
} from "../../domain/y-squared-crew";
import { crewHubDb, pgliteDatabase } from "../adapters/crew-hub-test-db";

// The crew without a Durable Object, on the real migration: every operation is
// a Postgres transaction under the project's lock (y-squared-crew-pg.ts), and
// the old alarm is the wake row's alarm_at. Nothing here may touch a Durable
// Object binding: the environment throws if it is read.

const world = vi.hoisted(() => ({
	database: undefined as unknown,
	deliver: vi.fn(),
	chat: { id: "y2", projectId: "p1", harness: "api", listedModelId: null },
}));
vi.mock("../adapters/database", () => ({ database: () => world.database }));
vi.mock("../adapters/database-scope", () => ({
	scopedDatabase: () => ({}),
	withDatabaseScope: (_url: string, run: () => unknown) => run(),
}));
vi.mock("../adapters/agent-sessions", () => ({
	agentSessionMetadataForOwner: async () => world.chat,
}));
vi.mock("../adapters/crew-facts", () => ({
	readThreadProgress: async () => [],
}));
vi.mock("../services/y-wake-delivery", () => ({
	deliverY2Wake: (...args: unknown[]) => world.deliver(...args),
}));
vi.mock("./background-jobs", () => ({
	admitQueuedTurns: async () => {},
	startBackgroundJob: async () => {},
}));
vi.mock("../adapters/api-turns", () => ({
	hasActiveApiTurn: async () => false,
}));
vi.mock("../adapters/ec2-workspace/live", () => ({
	withEc2Workspaces: (machines: unknown) => machines,
}));
vi.mock("../adapters/freestyle/api-key", () => ({
	readFreestyleApiKey: () => ({}),
}));
vi.mock("../adapters/freestyle/workspace-machines", () => ({
	createFreestyleWorkspaceMachines: () => ({}),
}));
vi.mock("../adapters/server-peer-inbox", () => ({
	removePendingServerPeerMessage: async () => {},
	serverPeerMessageAccepted: async () => true,
	stageServerPeerMessage: async () => {},
}));
vi.mock("../services/queued-user-messages", () => ({
	sendComposerMessage: () => ({}),
}));
vi.mock("../services/y-wake-gate", () => ({ yWakeGate: async () => ({}) }));

import {
	crewClientFor,
	noteCrewThread,
	runCrewDue,
	runDueCrews,
} from "./y-squared-crew-service";

/** An edge environment whose Durable Object bindings fail the test when read. */
const durableObjectReads: string[] = [];
const env = new Proxy(
	{ HYPERDRIVE: { connectionString: "postgres://test" } },
	{
		get(target, key) {
			if (key === "USER_HUBS" || key === "Y_SQUARED_CREWS") {
				durableObjectReads.push(String(key));
				throw new Error(`${String(key)} must not be used`);
			}
			return (target as Record<string | symbol, unknown>)[key];
		},
	},
) as never;

let db: PGlite;
beforeAll(async () => {
	db = await crewHubDb();
	await db.exec(`create table agent_session(id uuid primary key,user_id text,execution_place text not null default 'cloud',
	project_id text,device_id uuid,chat_role text,archived_at timestamptz);
	create table api_turn(id uuid primary key default gen_random_uuid(),session_id uuid,executor text);`);
}, 60_000);
let n = 0;
let project: string;
beforeEach(() => {
	world.database = pgliteDatabase(db);
	world.deliver.mockReset();
	world.deliver.mockResolvedValue(true);
	durableObjectReads.length = 0;
	project = `p-${++n}`;
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(T0);
});
afterEach(() => {
	vi.useRealTimers();
	expect(durableObjectReads).toEqual([]);
});

const T0 = 1_800_000_000_000;
const note = (over: Partial<CrewNote> = {}): CrewNote => ({
	sessionId: "t1",
	title: "Fix sign-up",
	state: "finished",
	waitingOn: null,
	prUrl: null,
	lastReply: "Done.",
	userId: "u",
	projectId: project,
	ySquaredId: "y2",
	...over,
});
const wakeRow = async () =>
	(
		await db.query<Record<string, number | null>>(
			"select * from ysq_wake_state where project_id=$1",
			[project],
		)
	).rows[0];
const events = async () =>
	(
		await db.query<{ session_id: string; kind: string }>(
			"select session_id,kind from ysq_wake_event where project_id=$1 order by id",
			[project],
		)
	).rows;

it("a local chat reaches Y² as state only: no reply, request, ask or pull request", async () => {
	const local = "11111111-1111-4111-8111-111111111111";
	await db.query(
		"insert into agent_session(id,user_id,execution_place) values($1,'u','device') on conflict do nothing",
		[local],
	);
	await noteCrewThread(
		env,
		note({
			sessionId: local,
			lastReply: "SECRET-REPLY",
			result: "SECRET-RESULT",
			prUrl: "https://github.com/a/b/pull/9",
		}),
	);
	const body = String(world.deliver.mock.calls[0]?.[1]?.body ?? "");
	expect(body).toContain("Fix sign-up");
	expect(body).not.toMatch(/SECRET|pull\/9/);
	const stored = await db.query("select * from ysq_crew where project_id=$1", [
		project,
	]);
	expect(JSON.stringify(stored.rows)).not.toMatch(/SECRET|pull\/9/);
});

it("a thread on a computer also reaches that computer's Y² in full, in its own crew, and wakes it", async () => {
	const device = "22222222-2222-4222-8222-222222222222";
	const thread = "33333333-3333-4333-8333-333333333333";
	const computerY2 = "44444444-4444-4444-8444-444444444444";
	await db.query(
		`insert into agent_session(id,user_id,execution_place,project_id,device_id,chat_role) values
		 ($1,'u','device','proj',$3,null),($2,'u','device','proj',$3,'y2')`,
		[thread, computerY2, device],
	);
	await noteCrewThread(
		env,
		note({ sessionId: thread, lastReply: "FULL-REPLY", result: "FULL-RESULT" }),
	);
	// The cloud crew (keyed by the project) holds state only.
	const cloud = await db.query("select * from ysq_crew where project_id=$1", [
		project,
	]);
	expect(JSON.stringify(cloud.rows)).not.toMatch(/FULL-/);
	// The computer's crew (keyed by its Y² chat) holds the words and woke that Y².
	const mine = await db.query("select * from ysq_crew where project_id=$1", [
		computerY2,
	]);
	expect(JSON.stringify(mine.rows)).toMatch(/FULL-REPLY/);
	const targets = world.deliver.mock.calls.map(
		(call) => call[1]?.target?.sessionId,
	);
	expect(targets).toContain(computerY2);
});

it("a thread on a computer with no Y² there reaches only the cloud crew, as state", async () => {
	const device = "55555555-5555-4555-8555-555555555555";
	const thread = "66666666-6666-4666-8666-666666666666";
	await db.query(
		"insert into agent_session(id,user_id,execution_place,project_id,device_id) values($1,'u','device','proj',$2)",
		[thread, device],
	);
	await noteCrewThread(
		env,
		note({ sessionId: thread, lastReply: "FULL-REPLY" }),
	);
	const all = await db.query("select * from ysq_crew where session_id=$1", [
		thread,
	]);
	expect(all.rows).toHaveLength(1);
	expect(JSON.stringify(all.rows)).not.toMatch(/FULL-REPLY/);
});

it("a settled thread arms the alarm and the due crew wakes Y² once", async () => {
	await noteCrewThread(env, note());
	// A wake due at once ran in the request that noted it.
	expect(world.deliver).toHaveBeenCalledTimes(1);
	expect(world.deliver.mock.calls[0][1].body).toContain(
		'"Fix sign-up" finished its turn',
	);
	expect(await events()).toEqual([]);
	expect((await wakeRow())?.pending).toBe(0);
});

it("concurrent due runs send one wake (the lock and the alarm slot)", async () => {
	await noteCrewThread(env, note({ state: "working", lastReply: null }));
	world.deliver.mockClear();
	const { crewTransaction } = await import("./y-squared-crew-pg");
	await crewTransaction(project, (crew) => crew.noteThread(note(), T0));
	await Promise.all([
		runCrewDue(env, project, 0),
		runCrewDue(env, project, 0),
		runCrewDue(env, project, 0),
	]);
	expect(world.deliver).toHaveBeenCalledTimes(1);
});

it("wakes of different threads keep their order under concurrent notes", async () => {
	const { crewTransaction } = await import("./y-squared-crew-pg");
	await Promise.all(
		["a", "b", "c", "d", "e"].map((id, index) =>
			crewTransaction(project, (crew) =>
				crew.noteThread(
					note({ sessionId: id, title: `thread ${id}` }),
					T0 + index,
				),
			),
		),
	);
	// Every note landed, none lost to another's update, one wake pending.
	expect((await events()).map((event) => event.session_id).sort()).toEqual([
		"a",
		"b",
		"c",
		"d",
		"e",
	]);
	const row = await wakeRow();
	expect(row?.pending).toBe(1);
	expect(row?.alarm_at).not.toBeNull();
	await runCrewDue(env, project, 0);
	expect(world.deliver).toHaveBeenCalledTimes(1);
	const body: string = world.deliver.mock.calls[0][1].body;
	for (const id of ["a", "b", "c", "d", "e"])
		expect(body).toContain(`thread ${id}`);
});

it("holds a wake while Y² is busy, then sends it as one when it is idle", async () => {
	world.deliver.mockResolvedValue({ held: "busy" });
	await noteCrewThread(env, note());
	expect(world.deliver).toHaveBeenCalledTimes(1);
	// Held: the changes stay and the crew looks again shortly.
	expect((await events()).length).toBe(1);
	const held = await wakeRow();
	expect(held?.pending).toBe(1);
	expect(held?.alarm_at).toBe(T0 + CREW_BUSY_RECHECK_MS);
	// Too early: the cron does nothing.
	await runDueCrews(env);
	expect(world.deliver).toHaveBeenCalledTimes(1);
	// Y² idles; the recheck is due and the cron sends the one batched wake.
	world.deliver.mockResolvedValue(true);
	vi.setSystemTime(T0 + CREW_BUSY_RECHECK_MS);
	await runDueCrews(env);
	expect(world.deliver).toHaveBeenCalledTimes(2);
	expect(await events()).toEqual([]);
});

it("a wake that could not be sent is kept and retried after a growing wait", async () => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	world.deliver.mockRejectedValueOnce(new Error("database blip"));
	await noteCrewThread(env, note());
	const failed = await wakeRow();
	expect(failed?.pending).toBe(1);
	expect(failed?.wake_failures).toBe(1);
	expect(failed?.alarm_at).toBe(T0 + wakeRetryDelayMs(1));
	expect((await events()).length).toBe(1);
	vi.setSystemTime(T0 + wakeRetryDelayMs(1));
	await runDueCrews(env);
	expect(world.deliver).toHaveBeenCalledTimes(2);
	expect(await events()).toEqual([]);
	expect((await wakeRow())?.wake_failures).toBe(0);
});

it("logs the wake as crew.wake with its decision", async () => {
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	await noteCrewThread(env, note());
	const lines = log.mock.calls.map((call) => String(call[0]));
	expect(lines.some((line) => line.startsWith("crew.wake {"))).toBe(true);
	expect(lines.find((line) => line.startsWith("crew.wake {"))).toContain(
		'"enqueued":true',
	);
});

it("never records or wakes for Y²'s own chat (is-y2)", async () => {
	await noteCrewThread(env, note({ sessionId: "y2" }));
	expect(world.deliver).not.toHaveBeenCalled();
	expect(await events()).toEqual([]);
	const rows = await db.query(
		"select 1 from ysq_crew where project_id=$1 and session_id='y2'",
		[project],
	);
	expect(rows.rows).toEqual([]);
});

it("the cron runs only the crews whose alarm is due", async () => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	const { crewTransaction } = await import("./y-squared-crew-pg");
	const quiet = `${project}-quiet`;
	// A working thread arms only a heartbeat, five minutes out: not due now.
	await crewTransaction(quiet, (crew) =>
		crew.noteThread(
			note({ state: "working", projectId: quiet, lastReply: null }),
			T0,
		),
	);
	await crewTransaction(project, (crew) => crew.noteThread(note(), T0));
	await runDueCrews(env);
	expect(world.deliver).toHaveBeenCalledTimes(1);
	expect(world.deliver.mock.calls[0][1].body).toContain("Fix sign-up");
});

it("reads and schedules through the client, in Postgres", async () => {
	const crew = crewClientFor(env, project);
	await noteCrewThread(env, note({ sessionId: "t9", title: "Nine" }));
	expect((await crew.list()).rows.map((row) => row.sessionId)).toEqual(["t9"]);
	expect((await crew.thread("t9"))?.title).toBe("Nine");
	const created = await crew.schedule?.(
		{ action: "create", prompt: "Digest", inMinutes: 120 },
		{ userId: "u", ySquaredId: "y2" },
	);
	expect(created).toMatchObject({ ok: true, action: "create" });
	expect((await crew.proactive?.())?.schedules).toHaveLength(1);
	const id = (await crew.proactive?.())?.schedules[0]?.id as string;
	expect(await crew.cancelSchedule?.(id)).toBe(true);
	expect((await crew.proactive?.())?.schedules).toHaveLength(0);
	await crew.saveSettings?.({ stallNudges: false });
	expect((await crew.proactive?.())?.settings.stallNudges).toBe(false);
});
