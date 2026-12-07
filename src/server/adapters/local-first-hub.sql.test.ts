import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	INBOX_MAX_PER_DEVICE,
	INBOX_TTL_MS,
} from "#/domain/device-hub-protocol";
import {
	fromBase64Url,
	generateSealingKey,
	openSealed,
	sealedContext,
	sealToPublicKey,
} from "#/domain/sealed-box";

/**
 * The hub migration (supabase/migrations/20261203020000_local_first_hub.sql)
 * on a real Postgres engine (PGlite): the new computer columns, the presence
 * writes the hub makes, and the sealed transit queue (enqueue, list, delete on
 * ack, expiry, per-device cap, cascade on removal). Nothing here touches a real
 * database; the migration is only read from disk.
 */
const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("./database", () => ({ database: () => holder.db }));

const devices = await import("./local-devices");
const inbox = await import("./local-chat-inbox");
const visibility = await import("./local-chat-visibility");
const { withCallerDevice } = await import("./caller-device");

let db: PGlite;
let device: string;
let bobsDevice: string;
const chat = randomUUID();
const bobsChat = randomUUID();

beforeEach(async () => {
	db = new PGlite();
	holder.db = db;
	await db.exec(`create table public.auth_user(id text primary key);
	create table public.agent_session(content_home text not null default 'account',title text,id uuid primary key,user_id text,project_id text,turn_status text,updated_at timestamptz,selected_branch text,working_branch text,parent_session_id uuid);
	create table public.api_turn(id uuid primary key,session_id uuid,user_id text,state text,
	 executor text not null default 'node' check (executor in ('node','durable-object')),created_at timestamptz default now());
	insert into auth_user values ('alice'),('bob');
	create role anon; create role authenticated;`);
	for (const file of [
		"20261121200000_local_devices.sql",
		"20261130110000_local_device_capabilities.sql",
		"20261202130000_local_device_remote_starts.sql",
		"20261203020000_local_first_hub.sql",
	])
		await db.exec(fs.readFileSync(`supabase/migrations/${file}`, "utf8"));
	device = await devices.createLocalDevice({ userId: "alice", name: "Mac" });
	bobsDevice = await devices.createLocalDevice({ userId: "bob", name: "PC" });
	await db.query(
		"insert into agent_session(id,user_id,project_id,execution_place,device_id,device_folder) values($1,'alice','p1','device',$2,'/a'),($3,'bob','p1','device',$4,'/b')",
		[chat, device, bobsChat, bobsDevice],
	);
});
afterEach(() => db.close());

const sealedFor = async (key: string, text: string, message = "m1") =>
	sealToPublicKey(
		key,
		new TextEncoder().encode(text),
		sealedContext(device, chat, message),
	);

describe("the migration", () => {
	it("is additive: existing computers get the defaults (reads on, hub off, no key)", async () => {
		const row = (
			await db.query<{
				remote_reads: boolean;
				hub_connected: boolean;
				public_key: string | null;
			}>(
				"select remote_reads,hub_connected,public_key from local_device where id=$1",
				[device],
			)
		).rows[0];
		expect(row).toEqual({
			remote_reads: true,
			hub_connected: false,
			public_key: null,
		});
	});

	it("can be run twice (idempotent) and refuses a malformed public key", async () => {
		await db.exec(
			fs.readFileSync(
				"supabase/migrations/20261203020000_local_first_hub.sql",
				"utf8",
			),
		);
		await expect(
			db.query("update local_device set public_key='not-a-key' where id=$1", [
				device,
			]),
		).rejects.toThrow();
	});

	it("is closed to the public roles", async () => {
		const grants = await db.query(
			"select grantee from information_schema.role_table_grants where table_name='local_chat_inbox' and grantee in ('anon','authenticated')",
		);
		expect(grants.rows).toEqual([]);
	});
});

describe("presence written by the hub", () => {
	it("marks online by hub with a key, then offline at once on the hub's word, and a plain heartbeat never clears the hub mark", async () => {
		const key = await generateSealingKey();
		expect(
			await devices.touchLocalDevice("alice", device, {
				running: 1,
				publicKey: key.publicKey,
				viaHub: true,
			}),
		).toBe(true);
		let row = (await devices.listLocalDevices("alice"))[0];
		expect(row?.hub_connected).toBe(true);
		// An HTTP heartbeat landing after the hub's write (the app sends one as it starts) leaves it.
		await devices.touchLocalDevice("alice", device, { running: 1 });
		expect((await devices.listLocalDevices("alice"))[0]?.hub_connected).toBe(
			true,
		);
		expect(row?.remote_reads).toBe(true);
		expect(
			devices.deviceSeenRecently(row?.last_seen_at ?? null, Date.now(), true),
		).toBe(true);
		// Five minutes of hub silence is still online by the hub's window, offline by the old heartbeat's.
		const later = Date.now() + 5 * 60_000;
		expect(
			devices.deviceSeenRecently(row?.last_seen_at ?? null, later, true),
		).toBe(true);
		expect(
			devices.deviceSeenRecently(row?.last_seen_at ?? null, later, false),
		).toBe(false);
		// Long past the window: offline either way.
		expect(
			devices.deviceSeenRecently(
				row?.last_seen_at ?? null,
				Date.now() + 20 * 60_000,
				true,
			),
		).toBe(false);
		await devices.markDeviceOffline("alice", device);
		row = (await devices.listLocalDevices("alice"))[0];
		expect(row?.hub_connected).toBe(false);
		expect(devices.deviceSeenRecently(row?.last_seen_at ?? null)).toBe(false);
		// The key stays published through a heartbeat that does not name one.
		await devices.touchLocalDevice("alice", device, { running: 0 });
		expect((await devices.deviceForLiveRead("alice", device))?.publicKey).toBe(
			key.publicKey,
		);
	});

	it("a revoked computer's presence write returns false (the hub closes the socket)", async () => {
		await devices.revokeLocalDevice("alice", device);
		expect(
			await devices.touchLocalDevice("alice", device, {
				running: 0,
				viaHub: true,
			}),
		).toBe(false);
		// Another user's call never touches it.
		expect(
			await devices.touchLocalDevice("bob", device, {
				running: 0,
				viaHub: true,
			}),
		).toBe(false);
	});

	it("remote reads default on, turn off for the owner only, and are read per computer", async () => {
		expect(await devices.deviceRemoteReads("alice", device)).toBe(true);
		expect(await devices.setDeviceRemoteReads("bob", device, false)).toBe(
			false,
		);
		expect(await devices.setDeviceRemoteReads("alice", device, false)).toBe(
			true,
		);
		expect(await devices.deviceRemoteReads("alice", device)).toBe(false);
		expect(await devices.deviceRemoteReads("bob", device)).toBeNull();
	});
});

describe("the sealed transit queue", () => {
	it("holds a sealed row that opens only with the computer's key, deletes it on ack, and keeps nothing readable", async () => {
		const key = await generateSealingKey();
		const sealed = await sealedFor(key.publicKey, "hello from my phone");
		expect(
			await inbox.enqueueInbox({
				userId: "alice",
				deviceId: device,
				chatId: chat,
				messageId: "m1",
				sealed,
				recipientKey: key.publicKey,
			}),
		).toBe("queued");
		// What the table holds is ciphertext: the text is nowhere in it.
		const raw = (
			await db.query<{ sealed: Uint8Array }>(
				"select sealed from local_chat_inbox",
			)
		).rows[0];
		expect(Buffer.from(raw?.sealed ?? []).toString("latin1")).not.toContain(
			"phone",
		);
		const rows = await inbox.listInbox("alice", device);
		expect(rows).toHaveLength(1);
		const row = rows[0];
		expect(row?.chatId).toBe(chat);
		expect(row?.recipientKey).toBe(key.publicKey);
		const opened = await openSealed(
			key.private,
			fromBase64Url(row?.sealed ?? ""),
			sealedContext(device, chat, "m1"),
		);
		expect(new TextDecoder().decode(opened)).toBe("hello from my phone");
		// The wrong message id (a row replayed under another id) does not open.
		await expect(
			openSealed(
				key.private,
				fromBase64Url(row?.sealed ?? ""),
				sealedContext(device, chat, "m2"),
			),
		).rejects.toThrow();
		// Another user's or another computer's ack deletes nothing.
		expect(await inbox.ackInbox("bob", bobsDevice, [row?.id ?? ""])).toBe(0);
		expect(await inbox.ackInbox("alice", bobsDevice, [row?.id ?? ""])).toBe(0);
		expect(await inbox.listInbox("alice", device)).toHaveLength(1);
		// The computer's ack deletes it.
		expect(await inbox.ackInbox("alice", device, [row?.id ?? ""])).toBe(1);
		expect(await inbox.listInbox("alice", device)).toEqual([]);
		expect(
			(await db.query("select count(*)::int as n from local_chat_inbox"))
				.rows[0],
		).toEqual({ n: 0 });
	});

	it("a redelivered message id is a duplicate, not a second row", async () => {
		const key = await generateSealingKey();
		const input = {
			userId: "alice",
			deviceId: device,
			chatId: chat,
			messageId: "m1",
			sealed: await sealedFor(key.publicKey, "x"),
			recipientKey: key.publicKey,
		};
		expect(await inbox.enqueueInbox(input)).toBe("queued");
		expect(await inbox.enqueueInbox(input)).toBe("duplicate");
		expect(await inbox.listInbox("alice", device)).toHaveLength(1);
	});

	it("expires in minutes: an expired row is neither offered nor kept past the sweep", async () => {
		const key = await generateSealingKey();
		await inbox.enqueueInbox({
			userId: "alice",
			deviceId: device,
			chatId: chat,
			messageId: "m1",
			sealed: await sealedFor(key.publicKey, "x"),
			recipientKey: key.publicKey,
		});
		const ttl = (
			await db.query<{ s: number }>(
				"select extract(epoch from expires_at-created_at)::float as s from local_chat_inbox",
			)
		).rows[0]?.s;
		expect(ttl).toBe(INBOX_TTL_MS / 1000);
		await db.query(
			"update local_chat_inbox set expires_at=now()-interval '1 second'",
		);
		expect(await inbox.listInbox("alice", device)).toEqual([]);
		expect(await inbox.oldestInboxAgeSeconds()).not.toBeNull();
		expect(await inbox.sweepInbox()).toBe(1);
		expect(await inbox.oldestInboxAgeSeconds()).toBeNull();
	});

	it("caps what waits for one computer and refuses an oversized box", async () => {
		const key = await generateSealingKey();
		for (let index = 0; index < INBOX_MAX_PER_DEVICE; index++)
			expect(
				await inbox.enqueueInbox({
					userId: "alice",
					deviceId: device,
					chatId: chat,
					messageId: `m${index}`,
					sealed: await sealedFor(key.publicKey, "x", `m${index}`),
					recipientKey: key.publicKey,
				}),
			).toBe("queued");
		expect(
			await inbox.enqueueInbox({
				userId: "alice",
				deviceId: device,
				chatId: chat,
				messageId: "one-too-many",
				sealed: await sealedFor(key.publicKey, "x"),
				recipientKey: key.publicKey,
			}),
		).toBe("full");
		expect(
			await inbox.enqueueInbox({
				userId: "bob",
				deviceId: bobsDevice,
				chatId: bobsChat,
				messageId: "big",
				sealed: new Uint8Array(300_000),
				recipientKey: key.publicKey,
			}),
		).toBe("too-large");
	});

	it("removing a computer deletes what waited for it", async () => {
		const key = await generateSealingKey();
		await inbox.enqueueInbox({
			userId: "alice",
			deviceId: device,
			chatId: chat,
			messageId: "m1",
			sealed: await sealedFor(key.publicKey, "x"),
			recipientKey: key.publicKey,
		});
		await db.query("delete from local_device where id=$1", [device]);
		expect(
			(await db.query("select count(*)::int as n from local_chat_inbox"))
				.rows[0],
		).toEqual({ n: 0 });
	});

	it("lists oldest first and only this computer's rows", async () => {
		const key = await generateSealingKey();
		for (const id of ["a", "b"])
			await inbox.enqueueInbox({
				userId: "alice",
				deviceId: device,
				chatId: chat,
				messageId: id,
				sealed: await sealedFor(key.publicKey, id, id),
				recipientKey: key.publicKey,
			});
		await inbox.enqueueInbox({
			userId: "bob",
			deviceId: bobsDevice,
			chatId: bobsChat,
			messageId: "z",
			sealed: await sealedFor(key.publicKey, "z", "z"),
			recipientKey: key.publicKey,
		});
		expect(
			(await inbox.listInbox("alice", device)).map((row) => row.messageId),
		).toEqual(["a", "b"]);
		expect((await inbox.listInbox("bob", device)).length).toBe(0);
	});
});

describe("a computer that is off shows nothing (behind the flag)", () => {
	const flag = (value: string | undefined) => {
		const before = process.env.YTIMESY_LOCAL_FIRST;
		if (value === undefined) delete process.env.YTIMESY_LOCAL_FIRST;
		else process.env.YTIMESY_LOCAL_FIRST = value;
		return () => {
			if (before === undefined) delete process.env.YTIMESY_LOCAL_FIRST;
			else process.env.YTIMESY_LOCAL_FIRST = before;
		};
	};
	const visibleChats = async () =>
		(
			await db.query<{ id: string }>(
				`select s.id from agent_session s where s.user_id='alice' and ${visibility.CHAT_VISIBLE_WHILE_COMPUTER_ONLINE_SQL}`,
			)
		).rows.map((row) => row.id);

	beforeEach(async () => {
		// Pairing marks a computer seen now; these tests start with it off.
		await db.query(
			"update local_device set last_seen_at=now()-interval '1 hour'",
		);
	});

	it("the SQL hides a chat while its computer is off and shows it when the heartbeat or the hub says online", async () => {
		expect(await visibleChats()).toEqual([]);
		await devices.touchLocalDevice("alice", device, { running: 0 });
		expect(await visibleChats()).toEqual([chat]);
		await db.query(
			"update local_device set last_seen_at=now()-interval '5 minutes' where id=$1",
			[device],
		);
		expect(await visibleChats()).toEqual([]);
		await db.query("update local_device set hub_connected=true where id=$1", [
			device,
		]);
		expect(await visibleChats()).toEqual([chat]);
		await db.query(
			"update local_device set last_seen_at=now()-interval '20 minutes' where id=$1",
			[device],
		);
		expect(await visibleChats()).toEqual([]);
		// A removed computer's chats are hidden too; a cloud chat is never affected.
		await db.query(
			"update local_device set last_seen_at=now(), revoked_at=now() where id=$1",
			[device],
		);
		expect(await visibleChats()).toEqual([]);
		const cloud = randomUUID();
		await db.query(
			"insert into agent_session(id,user_id,project_id) values($1,'alice','p1')",
			[cloud],
		);
		expect(await visibleChats()).toEqual([cloud]);
	});

	it("opening a chat on an off computer fails closed with a plain message, for a browser only, and only with the flag", async () => {
		const restore = flag("*");
		try {
			// A browser or phone (a request with no device identity): refused.
			await withCallerDevice(null, async () => {
				await expect(
					visibility.assertChatReadableNow("alice", chat),
				).rejects.toThrow(
					"Your computer is off. Turn it on to read this chat.",
				);
				// A cloud chat is not affected.
				const cloud = randomUUID();
				await db.query(
					"insert into agent_session(id,user_id,project_id) values($1,'alice','p1')",
					[cloud],
				);
				await visibility.assertChatReadableNow("alice", cloud);
			});
			// The desktop app (a device identity), and the cloud's own work (no request): not filtered.
			await withCallerDevice(device, () =>
				visibility.assertChatReadableNow("alice", chat),
			);
			await visibility.assertChatReadableNow("alice", chat);
			// Online: readable.
			await devices.touchLocalDevice("alice", device, {
				running: 0,
				viaHub: true,
			});
			await withCallerDevice(null, () =>
				visibility.assertChatReadableNow("alice", chat),
			);
		} finally {
			restore();
		}
		// Flag off: nothing changes.
		const off = flag(undefined);
		try {
			await db.query(
				"update local_device set hub_connected=false, last_seen_at=now()-interval '1 hour'",
			);
			await withCallerDevice(null, () =>
				visibility.assertChatReadableNow("alice", chat),
			);
			expect(
				await withCallerDevice(null, () =>
					visibility.hidesOfflineComputers("alice"),
				),
			).toBe(false);
		} finally {
			off();
		}
	});
});

describe("a browser is told a chat lives on a computer", () => {
	it("only for a browser or phone, only with the flag, only for a chat whose content is on the computer", async () => {
		await db.query(
			"update agent_session set content_home='device' where id=$1",
			[chat],
		);
		const cloud = randomUUID();
		await db.query(
			"insert into agent_session(id,user_id,project_id) values($1,'alice','p1')",
			[cloud],
		);
		const before = process.env.YTIMESY_LOCAL_FIRST;
		process.env.YTIMESY_LOCAL_FIRST = "*";
		try {
			await withCallerDevice(null, async () => {
				expect(
					await visibility.chatLivesOnComputerForBrowser("alice", chat),
				).toBe(true);
				expect(
					await visibility.chatLivesOnComputerForBrowser("alice", cloud),
				).toBe(false);
				// Another user's chat is not theirs to learn about.
				expect(
					await visibility.chatLivesOnComputerForBrowser("alice", bobsChat),
				).toBe(false);
			});
			// The desktop app reads its own copy: not told.
			await withCallerDevice(device, async () => {
				expect(
					await visibility.chatLivesOnComputerForBrowser("alice", chat),
				).toBe(false);
			});
			delete process.env.YTIMESY_LOCAL_FIRST;
			await withCallerDevice(null, async () => {
				expect(
					await visibility.chatLivesOnComputerForBrowser("alice", chat),
				).toBe(false);
			});
		} finally {
			if (before === undefined) delete process.env.YTIMESY_LOCAL_FIRST;
			else process.env.YTIMESY_LOCAL_FIRST = before;
		}
	});
});

describe("the web and phone list of a computer's chats (local-first phase 3)", () => {
	const label = async (id: string) =>
		(
			await db.query<{ title: string }>(
				"select title from agent_session where id=$1",
				[id],
			)
		).rows[0]?.title;

	it("a rename of the computer refreshes the neutral label of its content-free chats and leaves others alone", async () => {
		const other = randomUUID();
		await db.query(
			"insert into agent_session(id,user_id,project_id,execution_place,device_id,device_folder,content_home,title) values($1,'alice','p1','device',$2,'/a','account','My own title')",
			[other, device],
		);
		await db.query(
			"update agent_session set content_home='device',title='Chat on Mac' where id=$1",
			[chat],
		);
		await devices.touchLocalDevice("alice", device, {
			running: 0,
			name: "Mac",
		});
		expect(await label(chat)).toBe("Chat on Mac");
		await devices.touchLocalDevice("alice", device, {
			running: 0,
			name: "Studio",
		});
		expect(await label(chat)).toBe("Chat on Studio");
		expect(await label(other)).toBe("My own title");
		// Another user's chat is never touched by this computer's rename.
		expect(await label(bobsChat)).not.toBe("Chat on Studio");
	});
});
