import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { connectChatGptPlan } from "../cloud-plan";
import { type Desktop, journey } from "../harness";
import {
	answerMove,
	clickPlace,
	eventually,
	moveQuestionEnv,
	moveQuestions,
	movingModel,
	PLAN_SHOWN,
	readyToMove,
	type Server,
	serverOf,
	YES,
} from "../move";
import { WebPage } from "../web";

const context = inject("e2e");

// Found 2026-12-23: a chat that moved to the cloud asks for a model (its own
// was the computer's). The person picked their ChatGPT plan's, looked at
// another chat before sending, came back, and the chat asked again.

const TOGGLE = `(document.querySelector('[data-kind=chat-place] [role=radio][aria-checked=true]')?.textContent ?? '').trim()`;
const SHOWS = (text: string) =>
	`document.body.innerText.includes(${JSON.stringify(text)})`;
const REMEMBERED = `localStorage.getItem("ytimesy-composer-choice")`;
const MODEL = `(document.querySelector('#session-harness-select')?.textContent ?? '').trim()`;
/** Opens the model picker if needed and picks the plan's model; true once the composer shows it. */
const PICK_TERRA = `(() => {
	const select = document.querySelector('#session-harness-select');
	if (/terra/i.test(select?.textContent || '')) return true;
	const option = [...document.querySelectorAll('[data-model-option]')].find((e) => /terra/i.test(e.title || e.textContent));
	if (option) option.click();
	else {
		// The picker opens on a source: the plan's is the one asked for.
		const plan = document.querySelector('button[title$="ChatGPT subscription"]');
		if (!document.querySelector('.model-picker-catalog')) select?.click();
		else if (plan && plan.getAttribute('aria-pressed') !== 'true') plan.click();
	}
	return false;
})()`;

/** A chat that ran on this computer, moved to the cloud, with the person's ChatGPT plan connected. */
async function withMovedChat(
	app: Desktop,
	body: (moved: { chatId: string; server: Server }) => Promise<void>,
) {
	const server = await serverOf(context);
	const page = <T>(code: string) => app.c.eval<T>(code, false);
	let undoPlan: (() => Promise<void>) | null = null;
	try {
		await readyToMove(app, server, "move-app");
		app.model.script = movingModel;
		undoPlan = await connectChatGptPlan(context, "gpt-6.1-terra");
		await app.reload();
		const first = "Say hello to the team";
		const { chatId } = await app.startChatInAddedFolder(first);
		await app.waitForReply(chatId, first);
		await clickPlace(app, "Cloud");
		await eventually(() => page<boolean>(SHOWS(PLAN_SHOWN)), "the plan");
		await app.waitForState(chatId, "idle");
		await app.send(YES);
		await eventually(() => moveQuestions(app).length, "the question");
		answerMove(app, true);
		await eventually(
			async () => (await page<string>(TOGGLE)) === "Cloud",
			"the toggle on Cloud",
		);
		await body({ chatId, server });
	} finally {
		await undoPlan?.();
		await server.close();
	}
}

/** Picks the plan's model, leaves, comes back, sends: in the app's window or a browser. */
async function keepsPick(input: {
	page: <T>(code: string) => Promise<T>;
	open: (chatId: string) => Promise<void>;
	send: (text: string) => Promise<void>;
	moved: { chatId: string; server: Server };
}) {
	const { page, open, send, moved } = input;
	const other = await page<string>(
		`[...document.querySelectorAll('li.sidebar-chat-row[data-chat-id]')].find((row) => row.textContent.includes('Thread 2')).dataset.chatId`,
	);
	await open(other);
	await delay(1500);
	const otherModel = await page<string>(MODEL);
	await open(moved.chatId);
	await eventually(() => page<boolean>(PICK_TERRA), "the plan's model");
	await delay(500);
	const remembered = await page<string>(REMEMBERED);
	for (const round of ["once", "twice"]) {
		await open(other);
		await delay(1500);
		expect(await page<string>(MODEL), `the other chat's, ${round}`).toBe(
			otherModel,
		);
		await open(moved.chatId);
		await delay(2500);
		expect(await page<string>(MODEL), `the pick, ${round}`).toMatch(/terra/i);
	}
	expect(await page<string>(REMEMBERED), "the choice for new chats").toBe(
		remembered,
	);
	const next = "Now add a changelog";
	await send(next);
	await eventually(
		async () =>
			(await moved.server.items(moved.chatId)).some(
				(item) => item.text === next,
			),
		"the next message on the server",
		15_000,
	);
	await delay(2000);
	expect(
		(await moved.server.items(moved.chatId)).filter(
			(item) => item.text === next,
		),
		"sent once",
	).toHaveLength(1);
	const { rows } = await moved.server.client.query(
		"select harness, listed_model_id from agent_session where id=$1",
		[moved.chatId],
	);
	expect(rows[0], "on the picked model").toMatchObject({
		harness: "codex",
		listed_model_id: "gpt-6.1-terra",
	});
}

test(
	"a model picked in a chat that moved to the cloud is kept when the person looks at another chat before sending",
	() =>
		journey(
			context,
			"moved-chat-keeps-pick",
			(app) =>
				withMovedChat(app, (moved) =>
					keepsPick({
						page: (code) => app.c.eval(code, false),
						open: (chatId) => app.openThread(chatId),
						send: (text) => app.send(text),
						moved,
					}),
				),
			{ repos: ["move-app"], env: moveQuestionEnv },
		),
	180_000,
);

test(
	"in a browser too, a model picked in a chat that moved to the cloud is kept",
	() =>
		journey(
			context,
			"web-moved-chat-keeps-pick",
			(app) =>
				withMovedChat(app, async (moved) => {
					const web = await WebPage.open(context);
					try {
						await web.openThread(moved.chatId);
						await keepsPick({
							page: <T>(code: string) => web.page.evaluate(code) as Promise<T>,
							open: (chatId) => web.openThread(chatId),
							send: (text) => web.send(text),
							moved,
						});
					} catch (error) {
						await web.keepEvidence("web-moved-chat-keeps-pick");
						throw error;
					} finally {
						await web.close();
					}
				}),
			{ repos: ["move-app"], env: moveQuestionEnv },
		),
	180_000,
);
