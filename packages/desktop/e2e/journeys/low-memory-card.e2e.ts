import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { cloudChatsOn, RECORDS } from "../cloud-records";
import { type Desktop, journey } from "../harness";
import { readyToMove, serverOf } from "../move";

const context = inject("e2e");

// A new chat on a Mac that is low on memory asks where to start, and keeps the
// message until the answer: here (and then it rests for a while) or in the cloud.

const GB = 1024 ** 3;
const BOX = `document.querySelector('.composer-shell textarea')`;
const card = (app: Desktop) =>
	app.c.eval<string>(
		`document.querySelector('.low-memory-card')?.innerText ?? ''`,
		false,
	);

async function until(what: string, probe: () => Promise<boolean>) {
	const end = Date.now() + 30_000;
	while (!(await probe())) {
		if (Date.now() > end) throw new Error(`Never saw: ${what}`);
		await delay(100);
	}
}

async function lowMemory(app: Desktop) {
	writeFileSync(
		join(app.dir, "memory-load"),
		JSON.stringify({
			level: "warning",
			totalBytes: 16 * GB,
			usedBytes: 14.6 * GB,
			agents: { count: 4, bytes: 1.4 * GB },
			servers: { bytes: 2.8 * GB },
		}),
	);
	await app.c.eval(
		`localStorage.setItem('ytimesy.low-memory-card', '1')`,
		false,
	);
	await app.reload();
}

/** A new chat with this message typed and Send pressed once, whatever happens to it. */
async function press(app: Desktop, text: string) {
	await app.c.eval(
		`document.querySelector('.sidebar-section-add')?.click()`,
		false,
	);
	await delay(3_000);
	await until("the box", () => app.c.eval<boolean>(`Boolean(${BOX})`, false));
	await app.c.eval(`${BOX}.focus()`, false);
	await app.c.send("Input.insertText", { text });
	await delay(500);
	await app.c.eval(
		`document.querySelector('button.session-send').click()`,
		false,
	);
}

const click = (app: Desktop, label: string) =>
	app.c.eval(
		`[...document.querySelectorAll('.low-memory-card button')].find((b) => b.textContent.includes(${JSON.stringify(label)})).click()`,
		false,
	);

test("low on memory, a new chat asks first; Run here anyway sends it here, and the next one is not asked", () =>
	journey(
		context,
		"low-memory-card-here",
		async (app) => {
			await app.addProjectFromFolder();
			const { chatId } = await app.startChat("Hello there");
			await app.waitForReply(chatId, "Hello there");
			await lowMemory(app);

			const text = "Add a dark mode for receipts";
			await press(app, text);
			await until("the card", async () => (await card(app)) !== "");
			expect(await card(app)).toContain("14.6 of 16 GB");
			expect(await card(app)).toContain("4 agents");
			// A folder with no repository has no cloud to start in.
			expect(await card(app)).not.toContain("Start in the cloud");
			expect(await app.composerText()).toBe(text);
			expect(app.model.requestsFor(text), "nothing was sent").toHaveLength(0);
			await app.shot("low-memory-card-here");

			await click(app, "Run here anyway");
			await until("the message to run here", async () =>
				Boolean(app.model.requestsFor(text).length),
			);
			expect(await card(app)).toBe("");

			const next = "And now the invoices";
			await press(app, next);
			await until("the next one to run unasked", async () =>
				Boolean(app.model.requestsFor(next).length),
			);
		},
		{ repos: ["shop-app"] },
	));

test("low on memory, Start in the cloud sends the message to the cloud and nothing runs here", () =>
	journey(
		context,
		"low-memory-card-cloud",
		async (app) => {
			const server = await serverOf(context);
			let undo: (() => Promise<void>) | undefined;
			try {
				const cloud = await cloudChatsOn(
					server,
					RECORDS["an API key"],
					context,
				);
				// The account's GitHub, as the server records it: without one the
				// cloud asks for it first and keeps the message.
				const { rows: added } = await server.client.query<{ user_id: string }>(
					`insert into github_connection(user_id,github_user_id,encrypted_credentials)
					 select user_id,'e2e','e2e' from agent_session where id=$1
					 on conflict(user_id) do nothing returning user_id`,
					[cloud.cloudChat],
				);
				undo = async () => {
					for (const row of added)
						await server.client.query(
							"delete from github_connection where user_id=$1",
							[row.user_id],
						);
					await cloud.undo();
				};
				const { fullName } = await readyToMove(app, server, "osprey-app");
				await app.reload();
				const { chatId } = await app.startChatInAddedFolder("Hello there");
				await app.waitForReply(chatId, "Hello there");
				await lowMemory(app);

				const text = "Add a dark mode for receipts";
				await press(app, text);
				await until("the card", async () =>
					(await card(app)).includes("Start in the cloud"),
				);
				await app.shot("low-memory-card-cloud");
				// The chat's branch, so a cloud send has nothing to ask GitHub.
				await server.client.query(
					"update agent_session set working_branch='ytimesy/e2e', selected_branch='ytimesy/e2e' where id::text=$1",
					[(await app.path()).split("/thread/")[1] ?? ""],
				);
				await click(app, "Start in the cloud");
				await until("the message on the server", async () => {
					const { rows } = await server.client.query<{ n: string }>(
						`select ((select count(*) from agent_session where items::text like $1 or title like $1)
						 + (select count(*) from agent_session_item where item::text like $1))::text n`,
						[`%${text}%`],
					);
					return Number(rows[0]?.n) > 0;
				});
				expect(app.model.requestsFor(text), "nothing ran here").toHaveLength(0);
				const { rows } = await server.client.query<{ full_name: string }>(
					`select p.full_name from agent_session s join project p on p.id = s.project_id
					 where s.items::text like $1 or s.title like $1
					 or exists (select 1 from agent_session_item i where i.session_id = s.id and i.item::text like $1)`,
					[`%${text}%`],
				);
				expect(rows, "in the folder's own repository").toEqual([
					{ full_name: fullName },
				]);
				await app.shot("low-memory-card-in-the-cloud");
			} finally {
				await undo?.();
				await server.close();
			}
		},
		{ repos: ["osprey-app"] },
	));
