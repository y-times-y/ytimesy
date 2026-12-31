import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";
import { waitUntil } from "../mods";
import { serverOf } from "../move";

const context = inject("e2e");

// A thread that lives on the computer alone ended and the phone stayed quiet:
// the server never hears of such a thread. The computer now says how it ended,
// and the phone rings when nobody is at the computer, never both.

/** What the server handed over for the phones (stack.ts writes it down). */
const rung = () => {
	const file = join(context.root, "stack", "phone.jsonl");
	return existsSync(file)
		? readFileSync(file, "utf8")
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line) as Record<string, unknown>)
		: [];
};

test("a thread of this computer rings the phone when the person is away, and not while they are here", () =>
	journey(
		context,
		"mac-thread-rings-phone",
		async (app) => {
			const server = await serverOf(context);
			const last = async (agoSeconds: number) => {
				await server.client.query(
					`insert into person_presence(user_id,at,needs_you,finished)
					 select user_id,now()-$1::int*interval '1 second',true,true from phone_push_device
					 on conflict(user_id) do update set at=excluded.at,chat_id=null,needs_you=true,finished=true`,
					[agoSeconds],
				);
			};
			try {
				await server.client.query(
					`insert into phone_push_device(session_id,user_id,token)
					 select id,"userId",'ExponentPushToken[journey-phone-1]' from auth_session
					 where "userId"=(select user_id from local_device where revoked_at is null order by last_seen_at desc nulls last limit 1)
					 and "expiresAt">now() limit 1`,
				);
				await app.addProjectFromFolder();
				let release = app.model.hold("Fix the footer");
				const { chatId } = await app.startChat("Fix the footer");
				// The page has said its own by now.
				await delay(4_000);
				await last(600);
				release();
				await app.waitForReply(chatId, "Fix the footer");
				await waitUntil(async () => rung().length > 0, "the phone rings");
				const { rows } = await server.client.query<{ id: string }>(
					"select id from local_device where revoked_at is null",
				);
				expect(rung()).toHaveLength(1);
				expect(rung()[0]).toMatchObject({
					title: `A thread on your ${process.platform === "darwin" ? "Mac" : "computer"}`,
					body: "Finished",
					data: { sessionId: chatId },
				});
				const { deviceId } = (rung()[0]?.data ?? {}) as { deviceId?: string };
				expect(rows.map((row) => row.id)).toContain(deviceId);
				expect(JSON.stringify(rung())).not.toContain("footer");

				// Back at the computer: it rings there, so the phone stays quiet.
				release = app.model.hold("And the header");
				await app.send("And the header");
				await delay(4_000);
				await last(0);
				release();
				await app.waitForReply(chatId, "And the header");
				await delay(3_000);
				expect(rung()).toHaveLength(1);
			} finally {
				await server.client.query("delete from phone_push_device");
				await server.client.query("delete from person_presence");
				await server.close();
			}
		},
		{ repos: ["shop-app"] },
	));
