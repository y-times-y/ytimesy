import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import { WebPage } from "../web";

const context = inject("e2e");

// Found 2026-12-23 on the live site: a new chat on this computer, in a folder
// whose repository is also a cloud project, lost the Claude model picked for
// it after its first reply. The server's empty chat behind it names the model
// of the project's cloud chats; that replaced the chat's own, which this
// computer does not offer, so the picker emptied and Send stayed off.
const CLOUD_MODEL = "gpt-6.2-sol";

/** The stack's cloud project, its chats on a cloud model as a new chat's record then is; undone by `undo`. */
async function cloudProjectOn(modelId: string) {
	const db = new pg.Client({ connectionString: context.databaseUrl });
	await db.connect();
	const { rows } = await db.query<{
		id: string;
		listed_model_id: string | null;
		harness: string;
		full_name: string;
	}>(
		`select s.id, s.listed_model_id, s.harness, p.full_name from agent_session s
		 join project p on p.id = s.project_id
		 where p.full_name like '%/%' and s.parent_session_id is null`,
	);
	await db.query(
		"update agent_session set listed_model_id=$1, harness='api' where id::text = any($2)",
		[modelId, rows.map((row) => row.id)],
	);
	// A Claude login for cloud chats: with one the server's view says "connected"
	// and its model counts. No cloud turn runs here, so its token is a stand-in.
	const { rows: added } = await db.query<{ user_id: string }>(
		`insert into claude_subscription(user_id,sealed_token,status,connected_at,updated_at)
		 select user_id,'e2e','connected',now(),now() from agent_session where id=$1
		 on conflict(user_id) do nothing returning user_id`,
		[rows[0]?.id],
	);
	return {
		db,
		repository: rows[0]?.full_name ?? "",
		undo: async () => {
			for (const row of rows)
				await db.query(
					"update agent_session set listed_model_id=$2, harness=$3 where id=$1",
					[row.id, row.listed_model_id, row.harness],
				);
			for (const row of added)
				await db.query("delete from claude_subscription where user_id=$1", [
					row.user_id,
				]);
			await db.end();
		},
	};
}

/** The chat shows its own model, now and a moment later, and takes `text` on it. */
async function takesNext(
	app: Desktop,
	chat: { chatId: string; model: string },
	text: string,
) {
	await delay(4000);
	expect(await app.composerModel(), `the model before "${text}"`).toBe(
		chat.model,
	);
	await app.send(text);
	await app.waitForReply(chat.chatId, text);
	expect(
		app.model.requestsFor(text).map((request) => request.model),
		"sent once, on its model",
	).toEqual([app.model.requestsFor("Remember PELICAN")[0]?.model]);
}

test("a new chat on this computer keeps the Claude model picked for it when its repository is also a cloud project on another model, after its replies, a reload, and in a browser", () =>
	journey(
		context,
		"local-chat-cloud-project-model",
		async (app) => {
			const cloud = await cloudProjectOn(CLOUD_MODEL);
			let web: WebPage | null = null;
			try {
				execFileSync(
					"git",
					[
						"remote",
						"add",
						"origin",
						`https://github.com/${cloud.repository}.git`,
					],
					{ cwd: app.repos["pelican-app"] as string },
				);
				await app.reload();
				const chat = await app.startChatInAddedFolder("Remember PELICAN", {
					source: "claude-code",
					model: 1,
				});
				await app.waitForReply(chat.chatId, "Remember PELICAN");
				const { rows } = await cloud.db.query(
					"select listed_model_id from agent_session where id=$1",
					[chat.chatId],
				);
				console.log(
					`[e2e] picked ${chat.model}; the server's record: ${JSON.stringify(rows)}`,
				);
				expect(rows[0]?.listed_model_id, "the server's empty chat").toBe(
					CLOUD_MODEL,
				);
				// Read again by a page that remembers no pick of its own.
				await delay(3000);
				await app.reload();
				await app.openThread(chat.chatId);
				await takesNext(app, chat, "Second message");
				await app.reload();
				await app.openThread(chat.chatId);
				await takesNext(app, chat, "Third message");
				await cloud.db.query("update local_device set remote_starts = true");
				web = await WebPage.open(context);
				await web.openComputerChat(chat.chatId, "Remember PELICAN");
				await delay(3000);
				expect(await web.composerModel(), "its model in a browser").toBe(
					chat.model,
				);
				app.model.sent.add("From the browser");
				await web.send("From the browser");
				expect(await web.shows("Echo: From the browser"), "the reply").toBe(
					true,
				);
				expect(app.model.requestsFor("From the browser")[0]?.model).toBe(
					app.model.requestsFor("Remember PELICAN")[0]?.model,
				);
			} catch (error) {
				await web?.keepEvidence("local-chat-cloud-project-model");
				throw error;
			} finally {
				await web?.close();
				await cloud.undo();
			}
		},
		{ repos: ["pelican-app"], claudeCode: true },
	));
