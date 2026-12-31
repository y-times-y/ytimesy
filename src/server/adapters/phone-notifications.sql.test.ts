import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { HERE_COUNTS_MS } from "#/domain/person-presence";
import { type MessageSender, queuedUserItem } from "#/domain/session-item";

// A thread's end rings on one device, on the real tables: the phones unless
// the person is at a computer that rings, or has the thread in front of them.

const world = vi.hoisted(() => ({ database: undefined as unknown }));
vi.mock("./database", () => ({ database: () => world.database }));

import { noteHere } from "./person-presence";
import { tellPhones, tellPhonesOfComputerThread } from "./phone-notifications";

let db: PGlite;
const CHAT = "10000000-0000-4000-8000-000000000001";
const PROJECT = "20000000-0000-4000-8000-000000000001";
const MAC = "30000000-0000-4000-8000-000000000001";
const GONE = "30000000-0000-4000-8000-000000000002";
const both = { needsYou: true, finished: true };
const sent = vi.fn();

beforeAll(async () => {
	db = new PGlite();
	world.database = db;
	await db.exec(`create role anon; create role authenticated;
	 create table auth_user(id text primary key);
	 create table auth_session(id text primary key,"expiresAt" timestamptz not null);
	 create table agent_session(id uuid primary key,user_id text,project_id uuid,title text,
	  chat_role text,turn_status text,waiting_on text);
	 create table agent_session_item(session_id uuid,position int,kind text,item jsonb);
	 create table local_device(id uuid primary key,user_id text,platform text,revoked_at timestamptz);
	 create table api_turn(session_id uuid,state text);
	 create table agent_peer_inbox(recipient_id uuid,accepted boolean);
	 insert into local_device values('${MAC}','me','darwin',null),('${GONE}','me','darwin',now());
	 insert into auth_user values('me'),('other');
	 insert into auth_session values('phone',now()+interval '1 day'),('old',now()-interval '1 day');
	 insert into agent_session values('${CHAT}','me','${PROJECT}','Refunds',null,'completed',null);`);
	for (const file of [
		"20261227010000_phone_push_device.sql",
		"20261231090000_person_presence.sql",
	])
		await db.exec(readFileSync(`supabase/migrations/${file}`, "utf8"));
	vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
		sent(...JSON.parse(init.body));
		return Response.json({ data: [{ status: "ok" }] });
	});
}, 60_000);
afterAll(async () => {
	vi.unstubAllGlobals();
	await db.close();
});

const phone = (session: string, finished = true) =>
	db.query(
		"insert into phone_push_device(session_id,user_id,token,finished) values($1,'me',$2,$3)",
		[session, `ExponentPushToken[${session}-aaaaaaaa]`, finished],
	);
const ago = (ms: number) =>
	db.query(
		"update person_presence set at=now()-$1::int*interval '1 millisecond'",
		[ms],
	);
beforeEach(async () => {
	sent.mockClear();
	await db.exec("delete from phone_push_device; delete from person_presence");
});

it("a person without a phone is not written down, and their computer always rings", async () => {
	expect(await noteHere("me", { ...both, chatId: null })).toBeNull();
	await phone("old");
	expect(await noteHere("me", { ...both, chatId: null })).toBeNull();
	expect((await db.query("select * from person_presence")).rows).toEqual([]);
});

it("the computer hears what the phones ring for, and the last place counts", async () => {
	await phone("phone", false);
	const phones = { needsYou: true, finished: false };
	expect(await noteHere("me", { ...both, chatId: "a" })).toEqual(phones);
	expect(await noteHere("me", { ...both, chatId: null })).toEqual(phones);
	expect(
		(await db.query("select chat_id,finished from person_presence")).rows,
	).toEqual([{ chat_id: null, finished: true }]);
});

it("the phone rings when nobody is at a computer, once the last sign is old", async () => {
	await phone("phone");
	await tellPhones(CHAT);
	expect(sent).toHaveBeenCalledTimes(1);
	expect(sent.mock.calls[0]?.[0]).toMatchObject({
		body: "Finished",
		data: { projectId: PROJECT, sessionId: CHAT },
	});
	await noteHere("me", { ...both, chatId: null });
	await tellPhones(CHAT);
	expect(sent).toHaveBeenCalledTimes(1);
	await ago(HERE_COUNTS_MS + 1_000);
	await tellPhones(CHAT);
	expect(sent).toHaveBeenCalledTimes(2);
});

it("a computer that may not notify leaves it to the phone, except the thread in front of them", async () => {
	await phone("phone");
	const quiet = { needsYou: false, finished: false };
	await noteHere("me", { ...quiet, chatId: null });
	await tellPhones(CHAT);
	expect(sent).toHaveBeenCalledTimes(1);
	await noteHere("me", { ...quiet, chatId: CHAT });
	await tellPhones(CHAT);
	expect(sent).toHaveBeenCalledTimes(1);
});

it("a computer's own thread rings by the same rule, without its title", async () => {
	const ended = (userId = "me", deviceId = MAC) =>
		tellPhonesOfComputerThread({
			userId,
			deviceId,
			chatId: CHAT,
			end: "question",
		});
	await ended();
	expect(sent).not.toHaveBeenCalled();
	await phone("phone");
	await ended("other");
	await ended("me", GONE);
	expect(sent).not.toHaveBeenCalled();
	await ended();
	expect(sent).toHaveBeenCalledTimes(1);
	expect(sent.mock.calls[0]?.[0]).toMatchObject({
		title: "A thread on your Mac",
		body: "Has a question for you",
		data: { deviceId: MAC, sessionId: CHAT },
	});
	await noteHere("me", { ...both, chatId: null });
	await ended();
	expect(sent).toHaveBeenCalledTimes(1);
});

it("a Super agent that woke by itself is no news, one the person asked is", async () => {
	await phone("phone");
	const ends = async (sentBy: MessageSender) => {
		sent.mockClear();
		await db.query("delete from agent_session_item");
		await db.query(
			"insert into agent_session_item values($1,0,'userMessage',$2)",
			[
				CHAT,
				JSON.stringify(queuedUserItem("news", "m", undefined, [], sentBy)),
			],
		);
		await tellPhones(CHAT);
		return sent.mock.calls.length;
	};
	await db.exec("update agent_session set chat_role='y2'");
	expect(await ends("wake")).toBe(0);
	expect(await ends("helper")).toBe(0);
	expect(await ends("person")).toBe(1);
	await db.exec("update agent_session set waiting_on='question'");
	expect(await ends("wake")).toBe(1);
	await db.exec("update agent_session set chat_role=null,waiting_on=null");
});
