import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { connectChatGptPlan } from "../cloud-plan";
import { type Desktop, journey } from "../harness";
import {
	clickPlace,
	eventually,
	moveQuestionEnv,
	movingModel,
	PLAN_SHOWN,
	readyToMove,
	type Server,
	serverOf,
} from "../move";
import { WebPage } from "../web";

const context = inject("e2e");

// Found 2026-12-23 on the live site: the second message of a new chat on this
// computer could not be sent. The server's empty chat behind it was on the
// account's ChatGPT plan; its view, landing after the first reply, put the
// composer on that plan's harness, where no model of this computer counts. A
// chat on a computer is on ytimesy's own harness, whatever the server's record
// of it, or the account, is on.

type Undo = () => Promise<void>;

/** What the account's cloud chats run on, and so the server's empty chat behind a new local one. */
const RECORDS = {
	"an API key": {
		harness: "api",
		async connect(server: Server, userId: string) {
			const id = randomUUID();
			await server.client.query(
				`insert into model_connection(id,user_id,provider,label,base_url,sealed_credential,models,revision)
				 values($1,$2,'openai','OpenAI','https://api.openai.com/v1','e2e',$3::jsonb,$4)`,
				[
					id,
					userId,
					JSON.stringify([{ id: "gpt-6.2-sol", label: "GPT-6.2 Sol" }]),
					randomUUID(),
				],
			);
			return {
				model: `api/${id}/gpt-6.2-sol`,
				undo: async () => {
					await server.client.query(
						"delete from model_connection where id=$1",
						[id],
					);
				},
			};
		},
	},
	"a ChatGPT plan": {
		harness: "codex",
		async connect() {
			const model = "gpt-6.1-terra";
			return { model, undo: await connectChatGptPlan(context, model) };
		},
	},
	"a Claude login": {
		harness: "api",
		async connect(server: Server, userId: string) {
			const { rowCount } = await server.client.query(
				`insert into claude_subscription(user_id,sealed_token,status,connected_at,updated_at)
				 values($1,'e2e','connected',now(),now()) on conflict(user_id) do nothing`,
				[userId],
			);
			return {
				model: "claude-code/claude-opus-5-6",
				undo: async () => {
					if (rowCount)
						await server.client.query(
							"delete from claude_subscription where user_id=$1",
							[userId],
						);
				},
			};
		},
	},
	"nothing connected": {
		harness: "api",
		async connect() {
			return { model: "gpt-6.2-sol", undo: async () => undefined };
		},
	},
} as const;

/** The stack's cloud chats put on that login, as an account that uses it has them. */
async function cloudChatsOn(
	server: Server,
	record: (typeof RECORDS)[keyof typeof RECORDS],
): Promise<{ readonly cloudChat: string; readonly undo: Undo }> {
	const { rows } = await server.client.query<{
		id: string;
		user_id: string;
		harness: string;
		listed_model_id: string | null;
	}>(
		`select s.id, s.user_id, s.harness, s.listed_model_id from agent_session s
		 join project p on p.id = s.project_id
		 where p.full_name like '%/%' and s.parent_session_id is null
		 order by s.created_at`,
	);
	const { model, undo } = await record.connect(
		server,
		rows[0]?.user_id as string,
	);
	await server.client.query(
		"update agent_session set harness=$1, listed_model_id=$2 where id::text = any($3)",
		[record.harness, model, rows.map((row) => row.id)],
	);
	return {
		cloudChat: rows[0]?.id as string,
		undo: async () => {
			for (const row of rows)
				await server.client.query(
					"update agent_session set harness=$2, listed_model_id=$3 where id=$1",
					[row.id, row.harness, row.listed_model_id],
				);
			await undo();
		},
	};
}

type Chat = { chatId: string; model: string };

/** The composer still offers the chat's own model and takes `text` on it, with no pick again. */
async function takesNext(
	app: Desktop,
	chat: Chat,
	first: string,
	text: string,
) {
	await app.typeInComposer(text);
	expect(
		await app.c.eval(
			`({
				model: (document.querySelector('#session-harness-select')?.textContent || '').trim(),
				send: document.querySelector('button.session-send[aria-label="Send"]')?.disabled === false,
			})`,
			false,
		),
		`the composer with "${text}" typed`,
	).toEqual({ model: chat.model, send: true });
	await app.send(text);
	await app.waitForReply(chat.chatId, text);
	expect(
		app.model.requestsFor(text).map((request) => request.model),
		`"${text}" ran once, on the chat's model`,
	).toEqual([app.model.requestsFor(first)[0]?.model]);
}

/**
 * The server's view of the chat has landed, and the computer's own record of
 * the model is newer than the page's memory of the pick (on the live site the
 * two are often that way round): only the chat's own facts are left to go by.
 */
async function serverViewLanded(app: Desktop, chatId: string) {
	const id = JSON.stringify(chatId);
	await eventually(
		() =>
			app.c.eval<boolean>(
				`window.ytimesyDesktop.chats.page({ chatId: ${id} }).then(p => Boolean(p.local && p.fields && p.fields.connection))`,
			),
		"the server's view kept with the chat",
	);
	await app.c.eval(
		`window.ytimesyDesktop.chats.page({ chatId: ${id} }).then(p => window.ytimesyDesktop.chats.rememberView({ chatId: ${id}, fields: { listedModelId: p.fields.listedModelId, listedModelAt: Date.now() } }))`,
	);
	await delay(4000);
}

for (const [on, record] of Object.entries(RECORDS))
	test(
		`a new chat on this computer takes message after message on its picked model while the account's cloud chats run on ${on}`,
		() =>
			journey(
				context,
				`local-chat-harness-${on.replaceAll(" ", "-").toLowerCase()}`,
				async (app) => {
					const server = await serverOf(context);
					let undo: Undo | undefined;
					let web: WebPage | undefined;
					const failed: string[] = [];
					try {
						const cloud = await cloudChatsOn(server, record);
						undo = cloud.undo;
						await readyToMove(app, server, "heron-app");
						app.model.script = movingModel;
						await app.reload();
						for (const [source, name] of [
							["claude-code", "Claude Code"],
							["anthropic", "API key"],
							["codex", "ChatGPT plan"],
						] as const) {
							try {
								// The new chat is made from a cloud chat, on that chat's login.
								await app.openThread(cloud.cloudChat);
								await delay(1500);
								const first = `Remember HERON with ${name}`;
								const chat = await app.startChatInAddedFolder(first, {
									source,
								});
								await app.waitForReply(chat.chatId, first);
								const { rows } = await server.client.query(
									"select harness from agent_session where id=$1",
									[chat.chatId],
								);
								expect(rows, "the server's empty chat behind it").toEqual([
									{ harness: record.harness },
								]);
								await serverViewLanded(app, chat.chatId);
								await takesNext(app, chat, first, `Second with ${name}`);
								await app.reload();
								if (!(await app.path()).endsWith(chat.chatId))
									await app.openThread(chat.chatId);
								await delay(3000);
								await takesNext(app, chat, first, `Third with ${name}`);
								if (record.harness === "codex" && source === "claude-code") {
									await server.client.query(
										"update local_device set remote_starts = true",
									);
									web = await WebPage.open(context);
									await web.openComputerChat(chat.chatId, first);
									await delay(3000);
									expect(
										await web.composerModel(),
										"its model in a browser",
									).toBe(chat.model);
									app.model.sent.add("From the browser");
									await web.send("From the browser");
									expect(await web.shows("Echo: From the browser")).toBe(true);
									await app.waitForState(chat.chatId, "idle");
									await web.close();
									web = undefined;
								}
								await clickPlace(app, "Cloud");
								await eventually(
									() =>
										app.c.eval<boolean>(
											`[...document.querySelectorAll('[data-role=assistant]')].some(e => e.innerText.includes(${JSON.stringify(PLAN_SHOWN)}))`,
											false,
										),
									"the plan to move to the cloud",
								);
								await app.waitForState(chat.chatId, "idle");
							} catch (error) {
								// Every pick is tried: which ones fail is the finding.
								await web?.keepEvidence("local-chat-harness");
								await web?.close();
								web = undefined;
								failed.push(
									`${name}: ${error instanceof Error ? error.message : error}`,
								);
								await app.reload();
							}
						}
						expect(failed).toEqual([]);
					} finally {
						await web?.close();
						await undo?.();
						await server.close();
					}
				},
				{
					repos: ["heron-app"],
					claudeCode: true,
					codexCli: true,
					env: moveQuestionEnv,
				},
			),
		480_000,
	);
