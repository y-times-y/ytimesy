import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey, type ModelRequest } from "../harness";
import {
	answerMove,
	clickPlace,
	eventually,
	moveQuestionEnv,
	moveQuestions,
	movingModel,
	PLAN_SHOWN,
	readyToMove,
	serverOf,
	YES,
} from "../move";

const context = inject("e2e");

// Found 2026-12-22 on beta.10: only the message that started the turn was
// looked at. A Super agent's "yes" that joined the person's own turn with
// Send now moved the chat; the person's own "yes", sent while the agent was
// still at work after showing its plan, was refused.

const ASK = "Look after the thread that waits for an answer";
const SLOW = "Run the slow command";
const FIRST = "Say hello to the team";
const SEND = `document.querySelector('button[aria-label="Send queued message"]')`;

const text = (app: Desktop) =>
	app.c.eval<string>("document.body.innerText", false);
const sendNow = async (app: Desktop) => {
	await eventually(
		() => app.c.eval<boolean>(`Boolean(${SEND})`, false),
		"Send now on the waiting message",
	);
	await app.c.eval(`${SEND}.click()`, false);
};
/** What the move answered the first request that carried the yes. */
const answered = (app: Desktop) =>
	app.model.requests.find(
		(request) =>
			request.allUserText.includes(YES) &&
			/"?(ok|moved|error)"?/.test(request.lastToolResult) &&
			/approval|answered|moved|declined/.test(request.lastToolResult),
	)?.lastToolResult;

for (const [source, label, bash, options] of [
	["claude-code", "Claude Code", "Bash", { claudeCode: true }],
	["anthropic", "an API key", "bash", {}],
] as const) {
	test(`the person's yes sent now while the plan's turn still works counts, on ${label}`, () =>
		journey(
			context,
			`move-yes-own-turn-${source}`,
			async (app) => {
				const server = await serverOf(context);
				try {
					await readyToMove(app, server, "move-app");
					let working = false;
					app.model.script = (request: ModelRequest) => {
						const answer = movingModel(request);
						// It shows the plan, and goes on working in the same turn.
						if (
							!working &&
							request.toolsSince === 1 &&
							answer &&
							"text" in answer &&
							answer.text?.startsWith(PLAN_SHOWN)
						) {
							working = true;
							return {
								text: answer.text,
								tool: { name: bash, input: { command: "sleep 10" } },
							};
						}
						return answer;
					};
					const { chatId } = await app.startChatInAddedFolder(FIRST, {
						source,
					});
					await app.waitForReply(chatId, FIRST);
					await clickPlace(app, "Cloud");
					await eventually(
						async () => working && (await text(app)).includes(PLAN_SHOWN),
						"the plan in the chat, its turn still at work",
					);
					await app.send(YES);
					await sendNow(app);
					await eventually(
						() => moveQuestions(app).length === 1 || answered(app),
						"the Mac's own question",
						40_000,
					);
					expect(answered(app), "the move was refused").toBeUndefined();
					expect(moveQuestions(app)).toHaveLength(1);
					expect(await server.items(chatId), "sent while asking").toEqual([]);
					answerMove(app, true);
					await eventually(
						async () => (await server.items(chatId)).length,
						"the chat's history in the cloud",
					);
				} finally {
					await server.close();
				}
			},
			{ repos: ["move-app"], ...options, env: moveQuestionEnv },
		));

	test(`a Super agent's yes steered into the person's turn does not count, on ${label}`, () =>
		journey(
			context,
			`move-super-yes-sent-now-${source}`,
			async (app) => {
				const server = await serverOf(context);
				try {
					const github = await readyToMove(app, server, "move-app");
					let threadId = "";
					app.model.script = (request: ModelRequest) => {
						if (request.lastUser.includes(ASK))
							return request.toolsSince
								? { text: "Super agent done" }
								: {
										tool: {
											name: "message_thread",
											input: { id: threadId, text: YES },
										},
									};
						if (request.lastUser.includes(YES)) return movingModel(request);
						if (request.lastUser.includes(SLOW))
							return request.toolsSince
								? { text: "Slow command done" }
								: { tool: { name: bash, input: { command: "sleep 14" } } };
						return movingModel(request);
					};
					const { chatId } = await app.startChatInAddedFolder(FIRST, {
						source,
					});
					threadId = chatId;
					await app.waitForReply(chatId, FIRST);
					await clickPlace(app, "Cloud");
					await eventually(
						async () => (await text(app)).includes(PLAN_SHOWN),
						"the plan in the chat",
					);
					await app.waitForState(chatId, "idle");
					const project = await eventually(
						async () =>
							(await app.superAgentRows()).find(
								(row) => row.text.includes("move-app") && !row.pending,
							),
						"the project's Super agent",
					);
					// A turn of the person's own runs when the Super agent's yes arrives.
					await app.send(SLOW);
					await app.waitForState(chatId, "running", 30_000);
					await app.openSuperAgent(project.projectId);
					await app.pickModel(0, source);
					await app.send(ASK);
					await eventually(
						() =>
							app.model.requests.some(
								(request) =>
									request.lastUser.includes(ASK) && request.toolsSince,
							),
						"the Super agent's message sent",
					);
					// It steers: the person's running turn reads it, with nothing to press.
					await app.openThread(chatId);
					await eventually(
						() => answered(app) || moveQuestions(app).length,
						"the move's answer",
						40_000,
					);
					expect(
						moveQuestions(app),
						"the Mac was asked on a Super agent's yes",
					).toEqual([]);
					expect(answered(app)).toMatch(/Super agent, not by the user/);
					await delay(1000);
					expect(await server.items(chatId)).toEqual([]);
					expect(github.branches()).toEqual(["main"]);
				} finally {
					await server.close();
				}
			},
			{ repos: ["move-app"], ...options, env: moveQuestionEnv },
		));
}
