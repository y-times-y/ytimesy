import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { expect, inject, test } from "vitest";
import { onChatGptPlan } from "../cloud-plan";
import { type Desktop, journey } from "../harness";
import { serverOf } from "../move";
import { WebPage } from "../web";

const context = inject("e2e");

// Found 2026-12-23: a chat on this computer opened after a cloud chat on the
// person's ChatGPT plan kept that chat's harness. Its own model was dropped,
// and every message was refused with "This project is a folder on this
// computer. Choose this computer to chat.", although the toggle said This
// computer.

const rowOf = (title: string) =>
	`[...document.querySelectorAll('li.sidebar-chat-row[data-chat-id]')].find((row) => row.textContent.includes(${JSON.stringify(title)}))?.dataset.chatId ?? null`;
const REMEMBERED = `localStorage.getItem("ytimesy-composer-choice")`;

type Chats = {
	/** A cloud chat on the ChatGPT plan, and one on an API key. */
	plan: string;
	key: string;
	keyModel: string;
	here: string;
	model: string;
};

/** Two cloud chats and a chat on this computer that has a reply; `body`, then the plan undone. */
async function withChats(app: Desktop, body: (chats: Chats) => Promise<void>) {
	await app.openSidebar();
	const idOf = async (title: string) => {
		const id = await app.c.eval<string | null>(rowOf(title), false);
		if (!id) throw new Error(`No "${title}" in the sidebar`);
		return id;
	};
	const plan = await idOf("Thread 1");
	const key = await idOf("Thread 2");
	const undoPlan = await onChatGptPlan(context, plan, "gpt-6.1-terra");
	try {
		await app.reload();
		await app.openThread(key);
		const keyModel = await app.composerModel();
		await app.addProjectFromFolder();
		const here = await app.startChat("Alpha first");
		await app.waitForReply(here.chatId, "Alpha first");
		await body({ plan, key, keyModel, here: here.chatId, model: here.model });
	} finally {
		await undoPlan();
	}
}

const ranOn = (app: Desktop, text: string) =>
	app.model.requestsFor(text).map((request) => request.model);

/** The open chat on this computer shows its model and takes `text`, once, on it. */
async function takesNext(app: Desktop, chats: Chats, text: string) {
	expect.soft(await app.composerModel(), "its model").toBe(chats.model);
	await app.send(text);
	await app.waitForReply(chats.here, text);
	expect(ranOn(app, text), "sent once, on its model").toEqual(
		ranOn(app, "Alpha first"),
	);
}

for (const [name, between] of [
	["straight after", async () => undefined],
	["after a reload on", (app: Desktop) => app.reload()],
	["after a restart on", (app: Desktop) => app.restart()],
] as const)
	test(`a chat on this computer opened ${name} a cloud chat on a ChatGPT plan keeps its model and takes the next message`, () =>
		journey(
			context,
			`local-after-cloud-${name.replaceAll(" ", "-")}`,
			(app) =>
				withChats(app, async (chats) => {
					await app.openThread(chats.plan);
					await between(app);
					await app.openThread(chats.here);
					await takesNext(app, chats, "Alpha second");
				}),
			{ repos: ["stick-app"] },
		));

test(
	"switching between a chat on this computer and cloud chats, each keeps its own model, whatever was open before",
	() =>
		journey(
			context,
			"local-and-cloud-switching",
			(app) =>
				withChats(app, async (chats) => {
					const remembered = await app.c.eval<string>(REMEMBERED, false);
					// Back and Forward open a chat too.
					await app.openThread(chats.plan);
					await app.c.eval("history.back()", false);
					await delay(2500);
					expect(await app.path()).toContain(chats.here);
					await takesNext(app, chats, "Alpha back");
					// Open while the app reloads and starts again.
					await app.openThread(chats.plan);
					await app.openThread(chats.here);
					await app.reload();
					await app.openThread(chats.here);
					await takesNext(app, chats, "Alpha reloaded");
					// The computer's Super agent, from the plan's chat.
					await app.openThread(chats.plan);
					const project = (await app.projects()).find((item) => item.y2ChatId);
					await app.openSuperAgent(project?.id ?? "");
					expect(await app.composerModel(), "the Super agent's").not.toMatch(
						/terra/i,
					);
					await app.send("How is it going?");
					await expect
						.poll(() => ranOn(app, "How is it going?").length, {
							timeout: 30_000,
						})
						.toBe(1);
					// The other way: a cloud chat never takes the computer chat's.
					for (const before of [chats.here, chats.plan]) {
						await app.openThread(before);
						await app.openThread(chats.key);
						expect(await app.composerModel(), "the key's chat").toBe(
							chats.keyModel,
						);
					}
					await app.openThread(chats.here);
					await app.openThread(chats.plan);
					expect(await app.composerModel(), "the plan's chat").toMatch(
						/terra/i,
					);
					expect(
						await app.c.eval<string>(REMEMBERED, false),
						"the choice for new chats",
					).toBe(remembered);
					const server = await serverOf(context);
					try {
						// The person has answered the cloud question (Settings, Privacy).
						await server.client.query(
							`insert into training_consent(user_id,enabled,policy_version,source)
						 select user_id,false,'e2e','settings' from agent_session s where id=$1
						 and not exists (select 1 from training_consent t where t.user_id=s.user_id)`,
							[chats.plan],
						);
						await app.send("Cloud next");
						await expect
							.poll(
								async () =>
									(await server.items(chats.plan)).filter(
										(item) => item.text === "Cloud next",
									).length,
								{ timeout: 20_000 },
							)
							.toBe(1);
						const { rows } = await server.client.query(
							"select harness, listed_model_id from agent_session where id=$1",
							[chats.plan],
						);
						expect(rows[0], "the cloud message's model").toMatchObject({
							harness: "codex",
							listed_model_id: "gpt-6.1-terra",
						});
						expect(ranOn(app, "Cloud next"), "not on this computer").toEqual(
							[],
						);
					} finally {
						await server.client.end();
					}
				}),
			{ repos: ["stick-app"] },
		),
	240_000,
);

test("in a browser, a chat on a computer opened after a cloud chat on a ChatGPT plan takes the next message", () =>
	journey(
		context,
		"web-local-after-cloud",
		(app) =>
			withChats(app, async (chats) => {
				const db = new pg.Client({ connectionString: context.databaseUrl });
				await db.connect();
				await db.query("update local_device set remote_starts = true");
				await db.end();
				const web = await WebPage.open(context);
				try {
					await web.openThread(chats.plan);
					await web.openThread(chats.here);
					app.model.sent.add("Alpha second");
					await web.send("Alpha second");
					expect(await web.shows("Echo: Alpha second"), "the reply").toBe(true);
					expect(ranOn(app, "Alpha second")).toEqual(ranOn(app, "Alpha first"));
				} catch (error) {
					await web.keepEvidence("web-local-after-cloud");
					throw error;
				} finally {
					await web.close();
				}
			}),
		{ repos: ["stick-app"] },
	));

test("the chat shown after the open one is archived is on its own model, not the archived chat's", () =>
	journey(
		context,
		"archived-neighbour-model",
		(app) =>
			withChats(app, async (chats) => {
				await app.openThread(chats.plan);
				const server = await serverOf(context);
				try {
					const button = `document.querySelector('li.sidebar-chat-row[data-chat-id="${chats.plan}"] button[aria-label^="Archive"]')`;
					expect(
						await app.c.eval<boolean>(`Boolean(${button})`, false),
						"its Archive button",
					).toBe(true);
					await app.c.eval(`${button}.click()`, false);
					await expect
						.poll(() => app.path(), { timeout: 15_000 })
						.not.toContain(chats.plan);
					await delay(2500);
					const shown = (await app.path()).split("/thread/")[1] ?? "";
					expect(shown, "a neighbour opens").not.toBe("");
					const after = await app.composerModel();
					// The same chat as a person opens it from another one on an API key.
					await app.reload();
					await app.openThread(shown === chats.key ? chats.here : chats.key);
					await app.openThread(shown);
					expect(after, "the neighbour's model").toBe(
						await app.composerModel(),
					);
					expect(after).not.toMatch(/terra/i);
				} finally {
					await server.client.query(
						"update agent_session set archived_at=null where id=$1",
						[chats.plan],
					);
					await server.client.end();
				}
			}),
		{ repos: ["stick-app"] },
	));
