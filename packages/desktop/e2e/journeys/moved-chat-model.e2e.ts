import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { expect, inject, test } from "vitest";
import { cloudChatsOn, RECORDS } from "../cloud-records";
import { type Desktop, journey } from "../harness";
import { holdAnswers } from "../held-answers";
import {
	answerMove,
	clickPlace,
	eventually,
	MOVED,
	moveQuestionEnv,
	moveQuestions,
	movingModelWith,
	PLAN_SHOWN,
	readyToMove,
	serverOf,
	YES,
} from "../move";

const context = inject("e2e");

// Found 2026-12-23 on the live site, one move in six: a Claude Code chat that
// moved to the cloud showed "Select model" for good and took no message. The
// page had read the server's copy (which names no model) before it saw the
// move's call end, the only thing that made the composer take a cloud model.

const TOGGLE = `(document.querySelector('[data-kind=chat-place] [role=radio][aria-checked=true]')?.textContent ?? '').trim()`;
const MODEL = `(document.querySelector('#session-harness-select')?.textContent ?? '').trim()`;
const SHOWS = (text: string) =>
	`document.body.innerText.includes(${JSON.stringify(text)})`;
const SECRET = "MOVE_TOKEN";

/** The page's 5 s look at this computer's list never comes by itself (local-titles.ts). */
const NO_LIST_READS = `(() => {
	const every = window.setInterval;
	window.setInterval = (run, ms, ...rest) => ms === 5000 ? 0 : every(run, ms, ...rest);
})()`;

/** The server's answers after a move, told apart by the words in them. */
const ANSWERS = {
	place: /"place"/,
	row: /"listedModelId"(?![\s\S]*"turnStatus"[\s\S]*"blockedListedModelIds")[\s\S]*"title"/,
	chat: /"blockedListedModelIds"/,
} as const;
type Answer = keyof typeof ANSWERS;

type Order = {
	readonly name: string;
	/** The moving turn's end reaches the page only after the server's copy was read. */
	readonly endLate?: true;
	/** The page's own list of this computer's chats (read every 5 s) says it last. */
	readonly listLate?: true;
	/** The server's answers are held and land in this order, everything else after them. */
	readonly lands?: readonly Answer[];
};
const ORDERS: readonly Order[] = [
	{ name: "as they come" },
	{ name: "the turn's end last", endLate: true },
	{ name: "the computer's list last", listLate: true },
	{
		name: "the turn's end, then the computer's list",
		endLate: true,
		listLate: true,
	},
	{ name: "place, row, chat", lands: ["place", "row", "chat"] },
	{ name: "place, chat, row", lands: ["place", "chat", "row"] },
	{ name: "row, place, chat", lands: ["row", "place", "chat"] },
	{ name: "row, chat, place", lands: ["row", "chat", "place"] },
	{ name: "chat, place, row", lands: ["chat", "place", "row"] },
	{ name: "chat, row, place", lands: ["chat", "row", "place"] },
	{
		name: "chat, row, place, then the turn's end",
		lands: ["chat", "row", "place"],
		endLate: true,
	},
	{
		name: "place, row, chat, then the turn's end",
		lands: ["place", "row", "chat"],
		endLate: true,
	},
];

/** Holds the save of a moved secret: the chat is in the cloud, its moving turn has not ended. */
async function holdSecrets() {
	const client = new pg.Client({ connectionString: context.databaseUrl });
	await client.connect();
	await client.query("begin");
	await client.query("lock table project_secret in exclusive mode");
	let held = true;
	return async () => {
		if (!held) return;
		held = false;
		await client.query("rollback");
		await client.end();
	};
}

const toastsOfMove = async (app: Desktop) =>
	(await app.toasts())
		.map((toast) => toast.text)
		.filter((text) => text.startsWith("Now running in the cloud"));

for (const order of ORDERS)
	test(
		`a Claude Code chat that moved to the cloud takes the next message on a cloud model, whatever reaches the page first: ${order.name}`,
		() =>
			journey(
				context,
				`moved-chat-model-${order.name.replace(/\W+/g, "-")}`,
				async (app) => {
					const server = await serverOf(context);
					const page = <T>(code: string) => app.c.eval<T>(code, false);
					let undo: (() => Promise<void>) | null = null;
					let endTurn: (() => Promise<void>) | null = null;
					let answers: Awaited<ReturnType<typeof holdAnswers>> | null = null;
					try {
						await readyToMove(app, server, "move-app");
						writeFileSync(
							join(app.repos["move-app"] as string, ".env"),
							`${SECRET}=not-a-real-value\n`,
						);
						app.model.script = movingModelWith(order.endLate ? [SECRET] : []);
						undo = (
							await cloudChatsOn(server, RECORDS["a Claude login"], context)
						).undo;
						if (order.listLate) {
							await app.c.send("Page.enable");
							await app.c.send("Page.addScriptToEvaluateOnNewDocument", {
								source: NO_LIST_READS,
							});
						}
						await app.reload();
						const first = "Say hello to the team";
						const { chatId } = await app.startChatInAddedFolder(first, {
							source: "claude-code",
						});
						await app.waitForReply(chatId, first);
						await clickPlace(app, "Cloud");
						await eventually(() => page<boolean>(SHOWS(PLAN_SHOWN)), "a plan");
						await app.waitForState(chatId, "idle");
						await app.send(YES);
						await eventually(() => moveQuestions(app).length, "the question");
						if (order.endLate) endTurn = await holdSecrets();
						if (order.lands) answers = await holdAnswers(app);
						answerMove(app, true);
						await eventually(
							async () => (await server.items(chatId)).length,
							"the chat on the server",
						);
						if (!order.endLate) await app.waitForState(chatId, "idle");
						else
							expect(await page<boolean>(SHOWS(MOVED)), "still moving").toBe(
								false,
							);
						const landed: string[] = [];
						for (const kind of order.lands ?? []) {
							const until = Date.now() + 2_500;
							while (Date.now() < until) {
								if (await answers?.landNext(ANSWERS[kind])) landed.push(kind);
								else await delay(100);
							}
						}
						await answers?.landAll();
						// The page reads the server's copy while the turn is still open here:
						// it knows the chat moved, and says so, before that turn's end.
						if (order.endLate) {
							await delay(6_000);
							console.log(
								`[e2e] ${order.name}, before the end: ${JSON.stringify({ place: await page(TOGGLE), model: await page(MODEL), toasts: await toastsOfMove(app) })}`,
							);
							expect
								.soft(await page<string>(TOGGLE), "before the end")
								.toBe("Cloud");
							expect
								.soft(await page<string>(MODEL), "a model before the end")
								.not.toBe("Select model");
							await endTurn?.();
							await app.waitForState(chatId, "idle");
						}
						if (order.listLate) {
							await delay(4_000);
							await page(
								"window.dispatchEvent(new Event('ytimesy:local-entries-changed'))",
							);
						}
						await delay(4_000);
						// The closing message is only on this computer: it stays on screen.
						expect
							.soft(await page<boolean>(SHOWS(MOVED)), "the closing message")
							.toBe(true);
						console.log(
							`[e2e] ${order.name}: ${JSON.stringify({ landed: landed.join(" "), place: await page(TOGGLE), model: await page(MODEL), toasts: await toastsOfMove(app) })}`,
						);
						expect.soft(await page<string>(TOGGLE)).toBe("Cloud");
						expect
							.soft(await page<string>(MODEL), "a cloud model")
							.not.toBe("Select model");
						expect
							.soft(await toastsOfMove(app), "said once")
							.toEqual([
								"Now running in the cloud. Next message uses a cloud model.",
							]);
						const next = "Now add a changelog";
						const asked = app.model.requests.length;
						await app.send(next);
						await eventually(
							async () =>
								(await server.items(chatId)).some((item) => item.text === next),
							"the next message on the server",
							15_000,
						);
						await delay(2_000);
						expect(
							(await server.items(chatId)).filter((item) => item.text === next),
							"sent once",
						).toHaveLength(1);
						const { rows } = await server.client.query<{
							harness: string;
							listed_model_id: string;
						}>(
							"select harness, listed_model_id from agent_session where id=$1",
							[chatId],
						);
						expect(rows[0]?.harness).toBe("api");
						expect(rows[0]?.listed_model_id).toMatch(/^claude-code\//);
						expect(
							app.model.requests
								.slice(asked)
								.filter((request) => request.lastUser.includes(next)),
							"the next message ran on this computer",
						).toEqual([]);
						expect(await toastsOfMove(app), "still said once").toHaveLength(1);
					} finally {
						await endTurn?.();
						await answers?.stop();
						await undo?.();
						await server.close();
					}
				},
				{ repos: ["move-app"], claudeCode: true, env: moveQuestionEnv },
			),
		200_000,
	);
