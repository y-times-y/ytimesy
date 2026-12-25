import { createHash, randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import { serverOf } from "../move";
import { WebPage } from "../web";

const context = inject("e2e");

// A chat's agent asks to be woken (wake_me), so the person need not come back
// and ask: the chat says what it waits for, the person can cancel it, and the
// agent answers by itself when it happens, also after the app was closed.

/** The lines above the composer, as a person reads them. */
const waiting = (app: Desktop) =>
	app.c.eval<string[]>(
		`[...document.querySelectorAll('.composer-goal[data-kind=wake] .composer-goal-objective')].map((line) => line.textContent.trim())`,
		false,
	);

async function until<T>(
	read: () => Promise<T>,
	good: (value: T) => boolean,
	what: string,
	ms = 30_000,
) {
	const end = Date.now() + ms;
	let value = await read();
	while (!good(value) && Date.now() < end) {
		await delay(300);
		value = await read();
	}
	expect(good(value), `${what}: ${JSON.stringify(value)}`).toBe(true);
	return value;
}

const replies = async (app: Desktop) =>
	(await app.history())
		.filter((message) => message.role === "assistant")
		.map((message) => message.text);

/** The first request with each phrase calls wake_me; a woken turn says so. */
function agentThatWaits(app: Desktop, asks: Record<string, object>) {
	app.model.script = (request) => {
		if (request.lastUser.includes("Your wake fired:"))
			return { text: "Woken by the time." };
		if (request.lastUser.includes("ackground command"))
			return { text: "Woken by the command." };
		const ask = Object.entries(asks).find(([said]) =>
			request.lastUser.includes(said),
		);
		return ask && request.toolsSince === 0
			? { tool: { name: "wake_me", input: { action: "create", ...ask[1] } } }
			: undefined;
	};
}

test("a chat on this computer waits for a command and is woken by it; a cancelled one wakes no one", () =>
	journey(
		context,
		"chat-wakes-command",
		async (app) => {
			await app.addProjectFromFolder();
			agentThatWaits(app, {
				"Run the tests": {
					reason: "the tests",
					command: { command: "sleep 12; echo all green" },
				},
				"Watch the server": {
					reason: "the server",
					command: { command: "sleep 500" },
				},
			});
			const { chatId } = await app.startChat("Run the tests");
			await until(
				() => waiting(app),
				(lines) => lines.includes("Waiting for the tests"),
				"the line while it waits",
			);
			await app.shot("chat-wakes-waiting");
			await until(
				() => replies(app),
				(texts) => texts.some((text) => text.includes("Woken by the command.")),
				"the answer nobody asked for",
				60_000,
			);
			await until(
				() => waiting(app),
				(lines) => !lines.length,
				"no line after it",
			);
			await app.send("Watch the server");
			await until(
				() => waiting(app),
				(lines) => lines.includes("Waiting for the server"),
				"the second line",
			);
			await app.waitForState(chatId, "idle");
			await app.c.eval(
				`document.querySelector('button[aria-label="Cancel waiting for the server"]').click()`,
				false,
			);
			await until(
				() => waiting(app),
				(lines) => !lines.length,
				"no line after Cancel",
			);
			await delay(5_000);
			expect(
				(await replies(app)).filter((text) => text.includes("Woken by")),
			).toHaveLength(1);
			const { toasts, pageErrors } = await app.problems();
			expect([...toasts, ...pageErrors]).toEqual([]);
		},
		{ repos: ["wakes-app"] },
	));

test("a time that passes while the app is closed wakes the chat once it is open again", () =>
	journey(
		context,
		"chat-wakes-restart",
		async (app) => {
			await app.addProjectFromFolder();
			agentThatWaits(app, {
				"Check the build": { reason: "the build", time: { inMinutes: 1 } },
			});
			const { chatId } = await app.startChat("Check the build");
			await until(
				() => waiting(app),
				(lines) => lines.includes("Waiting for the build"),
				"the line while it waits",
			);
			await app.waitForState(chatId, "idle");
			await app.whileClosed(() => delay(65_000));
			await app.openThread(chatId);
			await until(
				() => replies(app),
				(texts) => texts.some((text) => text.includes("Woken by the time.")),
				"the answer after the restart",
				60_000,
			);
			await until(
				() => waiting(app),
				(lines) => !lines.length,
				"no line after it",
			);
			expect(
				(await app.userMessages()).filter((text) =>
					JSON.stringify(text).includes("Your wake fired:"),
				),
				"the wake is not shown as the person's message",
			).toEqual([]);
			const { toasts, pageErrors } = await app.problems();
			expect([...toasts, ...pageErrors]).toEqual([]);
		},
		{ repos: ["wakes-app"] },
	));

test("on the web a cloud chat's line is there from the first paint, its address takes calls, and Cancel ends both", () =>
	journey(context, "chat-wakes-web", async () => {
		const server = await serverOf(context);
		const made: string[] = [];
		/** A webhook wake on one of the account's seeded cloud chats. */
		const wakeOn = async (title: string, reason: string) => {
			const id = randomUUID();
			const token = randomBytes(32).toString("hex");
			const { rows } = await server.client.query<{ chat: string }>(
				`insert into chat_wake(id,user_id,session_id,reason,trigger,kind,repeats,timezone,token_hash,created_at,expires_at)
				 select $1,s.user_id,s.id,$2,'{"kind":"webhook","source":"CI"}'::jsonb,'webhook',true,'UTC',$3,$4::float8,$4::float8+3600000
				 from agent_session s where s.title=$5 limit 1 returning session_id as chat`,
				[
					id,
					reason,
					createHash("sha256").update(token).digest("hex"),
					Date.now(),
					title,
				],
			);
			expect(rows, `${title} is one of the seeded chats`).toHaveLength(1);
			made.push(id);
			return { id, token, chatId: rows[0]?.chat as string };
		};
		const post = (secret: string) =>
			fetch(`${context.origin}/api/wake/${secret}`, {
				method: "POST",
				body: "deployed",
			}).then((response) => response.status);
		try {
			const shown = await wakeOn("Thread 1", "the deploy");
			const html = await fetch(`${context.origin}/thread/${shown.chatId}`, {
				headers: { cookie: `better-auth.session_token=${context.cookie}` },
			}).then((response) => response.text());
			expect(html, "the server's own page has the line").toContain(
				"Waiting for the deploy",
			);
			const web = await WebPage.open(context);
			try {
				await web.openThread(shown.chatId);
				const line = web.page.getByText("Waiting for the deploy");
				await line.waitFor({ timeout: 30_000 });
				await web.page
					.getByRole("button", { name: "Cancel waiting for the deploy" })
					.click();
				await line.waitFor({ state: "detached", timeout: 15_000 });
				expect(web.pageErrors).toEqual([]);
			} finally {
				await web.close();
			}
			expect(await post(shown.token), "a cancelled address is dead").toBe(404);
			expect(await post(randomBytes(32).toString("hex"))).toBe(404);

			const called = await wakeOn("Thread 2", "the call");
			expect(await post(called.token)).toBe(202);
			const held = await server.client.query(
				"select body from chat_wake_event where wake_id=$1",
				[called.id],
			);
			expect(JSON.stringify(held.rows)).toContain("deployed");
			await server.client.query(
				"update chat_wake set status='cancelled' where id=$1",
				[called.id],
			);
			expect(await post(called.token), "the same address, cancelled").toBe(404);
		} finally {
			await server.client.query("delete from chat_wake where id = any($1)", [
				made,
			]);
			await server.client.end();
		}
	}));
