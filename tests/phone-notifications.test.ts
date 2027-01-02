import { PGlite } from "@electric-sql/pglite";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	expect,
	it,
	vi,
} from "vitest";
import { type MessageSender, queuedUserItem } from "../src/domain/session-item";
import {
	agentsNow,
	notifyPhones,
	registerPhone,
	tellAgents,
	tellPhones,
} from "../src/server/adapters/phone-notifications";
import { applyAllMigrations } from "./support/apply-migrations";

let db: PGlite;
const live = vi.hoisted(() => ({
	sent: [] as { token: string; box: { props: unknown; leavesAt?: number } }[],
	there: true,
}));
vi.mock("../src/server/adapters/apple-push", () => ({
	applePushKey: () => ({}),
	updateLiveBox: async (_key: unknown, token: string, box: never) => {
		live.sent.push({ token, box });
		return live.there;
	},
}));
vi.mock("../src/server/adapters/database", () => ({
	database: () => ({
		query: (sql: string, params?: unknown[]) => db.query(sql, params),
	}),
}));

const project = "00000000-0000-4000-8000-000000000001";
const workspace = "00000000-0000-4000-8000-000000000002";
const chat = "00000000-0000-4000-8000-000000000003";
const phoneA = "ExponentPushToken[phone-a-0001]";
const phoneB = "ExponentPushToken[phone-b-0001]";
const all = { needsYou: true, finished: true, working: false };

let sent: { to: string; title: string; body: string; data: unknown }[][] = [];
let answers: Response[] = [];

beforeAll(async () => {
	db = new PGlite();
	await db.exec("create role anon; create role authenticated;");
	await applyAllMigrations(db);
});
afterAll(() => db.close());
beforeEach(async () => {
	sent = [];
	answers = [];
	live.sent = [];
	live.there = true;
	vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
		const messages = JSON.parse(String(init.body));
		sent.push(messages);
		return (
			answers.shift() ??
			Response.json({ data: messages.map(() => ({ status: "ok" })) })
		);
	});
	await db.exec(`
		delete from auth_user;
		insert into auth_user(id,name,email,"emailVerified") values('alice','Alice','alice@example.test',true),('bob','Bob','bob@example.test',true);
		insert into auth_session(id,"expiresAt",token,"userId","updatedAt") values
		 ('s1',now()+interval '1 day','t1','alice',now()),('s2',now()+interval '1 day','t2','alice',now()),('s3',now()+interval '1 day','t3','bob',now());
		insert into project(id,user_id,repository_id,installation_id,full_name,branch) values('${project}','alice',1,1,'alice/app','main');
		insert into workspace(id,user_id,project_id,status) values('${workspace}','alice','${project}','ready');
		insert into agent_session(id,user_id,project_id,workspace_id,harness,status,title) values('${chat}','alice','${project}','${workspace}','codex','ready','Fix checkout');
		update agent_session set turn_status='completed' where id='${chat}';
	`);
});
afterEach(() => vi.unstubAllGlobals());

const phones = async () =>
	(
		await db.query<{ token: string }>(
			"select token from phone_push_device order by token",
		)
	).rows.map(({ token }) => token);

it("tells every phone of the person, and nobody else's", async () => {
	await registerPhone({ id: "s1", userId: "alice" }, { token: phoneA, ...all });
	await registerPhone({ id: "s3", userId: "bob" }, { token: phoneB, ...all });
	await tellPhones(chat);
	expect(sent).toHaveLength(1);
	expect(sent[0]).toEqual([
		expect.objectContaining({
			to: phoneA,
			title: "Fix checkout",
			body: "Finished",
			data: { projectId: project, sessionId: chat },
		}),
	]);
});

it("sends nothing with no phone, or with that switch off", async () => {
	await tellPhones(chat);
	await registerPhone(
		{ id: "s1", userId: "alice" },
		{ token: phoneA, needsYou: true, finished: false, working: false },
	);
	await tellPhones(chat);
	expect(sent).toHaveLength(0);
	await db.exec(
		`update agent_session set turn_status='failed' where id='${chat}'`,
	);
	await tellPhones(chat);
	expect(sent[0]?.[0]?.body).toBe("Failed");
});

it("signing out, or an expired session, ends a phone's notifications", async () => {
	await registerPhone({ id: "s1", userId: "alice" }, { token: phoneA, ...all });
	await db.exec(
		`update auth_session set "expiresAt"=now()-interval '1 minute' where id='s1'`,
	);
	await tellPhones(chat);
	expect(sent).toHaveLength(0);
	await db.exec("delete from auth_session where id='s1'");
	expect(await phones()).toEqual([]);
});

it("a phone that signs in as someone else leaves the first account", async () => {
	await registerPhone({ id: "s1", userId: "alice" }, { token: phoneA, ...all });
	await registerPhone({ id: "s3", userId: "bob" }, { token: phoneA, ...all });
	await tellPhones(chat);
	expect(sent).toHaveLength(0);
	expect(await phones()).toEqual([phoneA]);
});

it("forgets a phone the app was removed from", async () => {
	await registerPhone({ id: "s1", userId: "alice" }, { token: phoneA, ...all });
	await registerPhone({ id: "s2", userId: "alice" }, { token: phoneB, ...all });
	answers = [
		Response.json({
			data: [phoneA, phoneB].map(() => ({
				status: "error",
				details: { error: "DeviceNotRegistered" },
			})),
		}),
	];
	await tellPhones(chat);
	expect(await phones()).toEqual([]);
});

it("tries once more when Expo is busy", async () => {
	await registerPhone({ id: "s1", userId: "alice" }, { token: phoneA, ...all });
	answers = [new Response("busy", { status: 503 })];
	await tellPhones(chat);
	expect(sent).toHaveLength(2);
});

it("a stopped turn, a helper's turn and a failed send bother nobody", async () => {
	await registerPhone({ id: "s1", userId: "alice" }, { token: phoneA, ...all });
	const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
	const turn = { sessionId: chat, parentSessionId: null } as const;
	notifyPhones({ ...turn, state: "cancelled" });
	notifyPhones({ ...turn, state: "completed", parentSessionId: "lead" });
	expect(sent).toHaveLength(0);
	answers = [new Response("no", { status: 400 })];
	expect(() => notifyPhones({ ...turn, state: "completed" })).not.toThrow();
	await vi.waitFor(() => expect(warned).toHaveBeenCalledOnce());
	warned.mockRestore();
});

it("a Super agent that woke by itself is no news; one the person asked is", async () => {
	await registerPhone({ id: "s1", userId: "alice" }, { token: phoneA, ...all });
	await db.exec(`update agent_session set chat_role='y2' where id='${chat}'`);
	const ringsAfter = async (sentBy: MessageSender) => {
		sent = [];
		await db.exec("delete from agent_session_item");
		await db.query(
			`insert into agent_session_item(session_id,item_id,position,kind,starts_turn,item)
			 values($1,'m',0,'userMessage',true,$2)`,
			[
				chat,
				JSON.stringify(queuedUserItem("news", "m", undefined, [], sentBy)),
			],
		);
		await tellPhones(chat);
		return sent.length;
	};
	expect(await ringsAfter("wake")).toBe(0);
	expect(await ringsAfter("helper")).toBe(0);
	expect(await ringsAfter("person")).toBe(1);
	await db.exec(
		`update agent_session set waiting_on='question' where id='${chat}'`,
	);
	expect(await ringsAfter("wake")).toBe(1);
});

it("a note about the machine is no work left: the thread's end still rings", async () => {
	await registerPhone({ id: "s1", userId: "alice" }, { token: phoneA, ...all });
	const note = (id: string) =>
		db.query(
			"insert into agent_peer_inbox(id,recipient_id,message) values($1,$2,'note')",
			[id, chat],
		);
	await note(`fresh-machine:${chat}`);
	await note(`setup-catch-up:${chat}`);
	await tellPhones(chat);
	expect(sent).toHaveLength(1);
	// A message waiting for the agent does go on.
	await note("message");
	await tellPhones(chat);
	expect(sent).toHaveLength(1);
});

const turn = (state: string, ago = "0 minutes") =>
	db.exec(
		`insert into api_turn(id,session_id,user_id,model_id,connection_revision,state,created_at,updated_at)
		 values(gen_random_uuid(),'${chat}','alice','m','r','${state}',now()-interval '${ago}',now()-interval '${ago}')`,
	);

it("shows every agent in one quiet notification that replaces itself", async () => {
	await registerPhone(
		{ id: "s1", userId: "alice" },
		{ token: phoneA, ...all, working: true },
	);
	await registerPhone({ id: "s2", userId: "alice" }, { token: phoneB, ...all });
	await turn("running");
	await db.exec(
		`update agent_session set turn_status='running' where id='${chat}'`,
	);
	await tellAgents("alice");
	expect(sent).toEqual([
		[
			{
				to: phoneA,
				title: "1 working",
				body: "Fix checkout: working",
				tag: "agents",
				collapseId: "agents",
				channelId: "agents",
				priority: "high",
			},
		],
	]);
});

it("shows nothing of old work, of a helper, or to another person", async () => {
	for (const [id, userId, token] of [
		["s1", "alice", phoneA],
		["s3", "bob", phoneB],
	] as const)
		await registerPhone({ id, userId }, { token, ...all, working: true });
	await turn("completed", "2 hours");
	await tellAgents("alice");
	await tellAgents("bob");
	expect(sent).toHaveLength(0);
	await db.exec(
		`update agent_session set waiting_on='question' where id='${chat}'`,
	);
	await tellAgents("alice");
	expect(sent[0]?.[0]?.title).toBe("1 needs you");
});

it("leaves a Super agent's own wakes out", async () => {
	await registerPhone(
		{ id: "s1", userId: "alice" },
		{ token: phoneA, ...all, working: true },
	);
	await turn("running");
	await db.exec(
		`update agent_session set chat_role='y2',turn_status='running' where id='${chat}'`,
	);
	await tellAgents("alice");
	expect(sent).toHaveLength(0);
});

const boxes = async () =>
	(
		await db.query<{ live_token: string | null }>(
			"select live_token from phone_push_device",
		)
	).rows.map((row) => row.live_token);
const liveToken = "ab".repeat(40);

it("keeps an iPhone's box up to date, without a notification, until the work is over", async () => {
	await registerPhone(
		{ id: "s1", userId: "alice" },
		{ token: phoneA, ...all, liveToken },
	);
	await turn("running");
	await db.exec(
		`update agent_session set turn_status='running' where id='${chat}'`,
	);
	await tellAgents("alice");
	expect(sent).toHaveLength(0);
	expect(live.sent).toHaveLength(1);
	expect(live.sent[0]).toMatchObject({
		token: liveToken,
		box: {
			name: "Agents",
			props: {
				title: "1 working",
				rows: [{ title: "Fix checkout", since: expect.any(Number) }],
			},
		},
	});
	expect(live.sent[0]?.box.leavesAt).toBeUndefined();
	expect(await agentsNow("alice")).toEqual(live.sent[0]?.box.props);
	expect(await agentsNow("bob")).toBeNull();
	await db.exec(`update api_turn set state='completed';
		update agent_session set turn_status='completed' where id='${chat}'`);
	await tellAgents("alice");
	expect(live.sent[1]?.box.leavesAt).toBeGreaterThan(Date.now());
	expect(await boxes()).toEqual([null]);
	await tellAgents("alice");
	expect(live.sent).toHaveLength(2);
});

it("forgets a box the person swiped away", async () => {
	await registerPhone(
		{ id: "s1", userId: "alice" },
		{ token: phoneA, ...all, liveToken },
	);
	await turn("running");
	live.there = false;
	await tellAgents("alice");
	expect(await boxes()).toEqual([null]);
});
