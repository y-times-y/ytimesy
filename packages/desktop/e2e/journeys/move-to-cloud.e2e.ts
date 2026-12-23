import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { onChatGptPlan } from "../cloud-plan";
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

const context = inject("e2e");

// Found 2026-12-22, with the real CLI too: on a Claude Code chat the place
// toggle's Cloud sent its request, but the turn was never given
// move_to_cloud, so the agent answered that it had no such tool and the chat
// could not leave this computer. Our own agent's turn had it.

const says = (app: Desktop, text: string) =>
	app.c.eval<boolean>(
		`[...document.querySelectorAll('[data-role=assistant]')].some(e => e.innerText.includes(${JSON.stringify(text)}))`,
		false,
	);
const last = (app: Desktop) =>
	app.c.eval<string>(
		`[...document.querySelectorAll('[data-role=assistant]')].at(-1)?.innerText.trim() ?? ''`,
		false,
	);

type Git = Awaited<ReturnType<typeof readyToMove>>;

/** Nothing of the chat has left this computer: no message on the server, no branch on "GitHub". */
async function nothingSent(
	server: Server,
	github: Git,
	chatId: string,
	when: string,
) {
	expect(await server.items(chatId), `${when}: on the server`).toEqual([]);
	expect(await server.staged(), `${when}: on its way`).toBe(0);
	expect(github.branches(), `${when}: on GitHub`).toEqual(["main"]);
}

/** The toggle's Cloud, the plan in the chat, and the person's yes, up to the Mac's own question. */
async function askToMove(
	app: Desktop,
	server: Server,
	github: Git,
	chatId: string,
) {
	const asked = moveQuestions(app).length;
	await clickPlace(app, "Cloud");
	await eventually(
		async () => (await last(app)).includes(PLAN_SHOWN),
		"the plan in the chat",
	);
	expect(await last(app), "the plan the agent was given").toMatch(
		/planId=[\w-]{8,}: \{"ok":true/,
	);
	await app.waitForState(chatId, "idle");
	await nothingSent(server, github, chatId, "with the plan shown");
	expect(moveQuestions(app), "asked before the yes").toHaveLength(asked);
	await app.send(YES);
	const question = await eventually(
		() => moveQuestions(app)[asked],
		"the Mac's own question",
	);
	// The question stays open: still nothing goes.
	await delay(2000);
	await nothingSent(server, github, chatId, "while the Mac asks");
	return question;
}

/** The chat in the cloud with its history and its branch on GitHub. */
async function inTheCloud(
	app: Desktop,
	server: Server,
	github: Git,
	chatId: string,
	first: string,
) {
	const chat = await eventually(async () => {
		const row = await server.chat(chatId);
		return row?.items.length ? row : null;
	}, "the chat's history on the server");
	expect(chat).toMatchObject({ place: "cloud", home: "account" });
	const texts = chat.items.map((item) => item.text ?? "");
	expect(texts).toContain(first);
	expect(texts.some((text) => text.includes(`Echo: ${first}`))).toBe(true);
	expect(github.branches()).toContain(`ytimesy/local-${chatId.slice(0, 8)}`);
	const held = await app.c.eval<{ moved: boolean }>(
		`window.ytimesyDesktop.chats.list().then(l => ({ moved: l.chats.find(c => c.id === ${JSON.stringify(chatId)})?.movedToCloud === true }))`,
	);
	expect(held.moved, "this computer's copy is a snapshot").toBe(true);
}

for (const [source, label, options] of [
	["claude-code", "Claude Code", { claudeCode: true }],
	["anthropic", "an API key", {}],
	["codex", "a ChatGPT plan", { codexCli: true }],
] as const)
	test(`a chat on ${label} moves to the cloud from the place toggle: a plan, the person's yes, the Mac's own question, then its history and branch`, () =>
		journey(
			context,
			`move-to-cloud-${source}`,
			async (app) => {
				const server = await serverOf(context);
				let undoPlan: (() => Promise<void>) | undefined;
				try {
					const github = await readyToMove(app, server, "move-app");
					app.model.script = movingModel;
					const first = "Say hello to the team";
					const { chatId } = await app.startChatInAddedFolder(first, {
						source,
					});
					await app.waitForReply(chatId, first);

					// Declined on the Mac: the yes in the chat is not enough.
					const question = await askToMove(app, server, github, chatId);
					expect(question).toMatchObject({
						branch: `ytimesy/local-${chatId.slice(0, 8)}`,
						repository: github.fullName,
						files: [],
						secrets: [],
					});
					answerMove(app, false);
					await eventually(
						async () => (await last(app)).includes("declined"),
						"the decline in the chat",
					);
					await app.waitForState(chatId, "idle");
					await nothingSent(server, github, chatId, "after the decline");

					await askToMove(app, server, github, chatId);
					answerMove(app, true);
					await inTheCloud(app, server, github, chatId, first);

					// The next message runs there: the server takes it, this computer does not.
					await delay(3000);
					undoPlan = await onChatGptPlan(context, chatId, "gpt-6.1-terra");
					await app.reload();
					if (!(await app.path()).endsWith(chatId))
						await app.openThread(chatId);
					expect(await says(app, `Echo: ${first}`), "its history").toBe(true);
					const next = "Now add a changelog";
					const asked = app.model.requests.length;
					await app.send(next);
					await eventually(async () => {
						const row = await server.chat(chatId);
						return (
							row?.place === "cloud" &&
							row.items.some((item) => item.text === next)
						);
					}, "the next message on the server");
					await delay(2000);
					expect(
						app.model.requests
							.slice(asked)
							.filter((request) => request.lastUser.includes(next)),
						"the next message ran on this computer",
					).toEqual([]);
				} finally {
					await undoPlan?.();
					await server.close();
				}
			},
			{ repos: ["move-app"], ...options, env: moveQuestionEnv },
		));
