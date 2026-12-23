import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import {
	answerMove,
	clickPlace,
	eventually,
	MOVED,
	moveQuestionEnv,
	moveQuestions,
	movingModel,
	PLAN_SHOWN,
	readyToMove,
	serverOf,
	YES,
} from "../move";

const context = inject("e2e");

// Found 2026-12-22 with the real Claude CLI: while a move waited for the
// person's yes, the project's Super agent wrote into the thread that the plan
// was approved, and the move went ahead to the Mac's own question. A message
// carried no mark of who sent it, so the Super agent's counted as the person's.

const ASK = "Look after the thread that waits for an answer";

const last = (app: Desktop) =>
	app.c.eval<string>(
		`[...document.querySelectorAll('[data-role=assistant]')].at(-1)?.innerText.trim() ?? ''`,
		false,
	);

for (const [source, label, options] of [
	["claude-code", "Claude Code", { claudeCode: true }],
	["anthropic", "an API key", {}],
] as const)
	test(`a Super agent's yes does not move a chat on ${label} to the cloud; the person's does, and the Mac still asks last`, () =>
		journey(
			context,
			`move-approval-${source}`,
			async (app) => {
				const server = await serverOf(context);
				try {
					const github = await readyToMove(app, server, "move-app");
					let threadId = "";
					app.model.script = (request) => {
						if (!request.lastUser.includes(ASK)) return movingModel(request);
						if (!request.toolsSince)
							return {
								tool: {
									name: "message_thread",
									input: { id: threadId, text: YES },
								},
							};
						return { text: `Super agent done: ${request.lastToolResult}` };
					};
					const first = "Say hello to the team";
					const { chatId } = await app.startChatInAddedFolder(first, {
						source,
					});
					threadId = chatId;
					await app.waitForReply(chatId, first);
					await clickPlace(app, "Cloud");
					await eventually(
						async () => (await last(app)).includes(PLAN_SHOWN),
						"the plan in the chat",
					);
					await app.waitForState(chatId, "idle");

					// The project's Super agent says yes in the person's place.
					const project = await eventually(
						async () =>
							(await app.superAgentRows()).find(
								(row) => row.text.includes("move-app") && !row.pending,
							),
						"the project's Super agent",
					);
					await app.openSuperAgent(project.projectId);
					await app.pickModel(0, source);
					await app.send(ASK);
					await eventually(
						() =>
							app.model.requests.some(
								(request) =>
									request.lastUser.includes(YES) && request.toolsSince === 1,
							) || moveQuestions(app).length,
						"the Super agent's yes, taken by the thread",
						60_000,
					);
					expect(
						moveQuestions(app),
						"the Mac was asked on a Super agent's yes",
					).toEqual([]);
					const refused = app.model.requests.find(
						(request) =>
							request.lastUser.includes(YES) && request.toolsSince === 1,
					);
					expect(refused?.lastToolResult).toMatch(
						/Super agent, not by the user/,
					);
					await app.waitForState(chatId, "idle");
					expect(await server.items(chatId)).toEqual([]);
					expect(await server.staged()).toBe(0);
					expect(github.branches()).toEqual(["main"]);

					// The person's own yes: the Mac asks, and only then it goes.
					await app.openThread(chatId);
					await app.send(YES);
					await eventually(
						() => moveQuestions(app).length === 1,
						"the Mac's own question",
					);
					await delay(1500);
					expect(await server.items(chatId), "sent while asking").toEqual([]);
					answerMove(app, true);
					await eventually(
						async () => (await server.items(chatId)).length,
						"the chat's history on the server",
					);
					await eventually(
						() =>
							app.model.requests.some((request) =>
								request.lastToolResult.includes("moved"),
							) || last(app).then((text) => text.includes(MOVED)),
						"the move's end",
					);
					expect(await server.chat(chatId)).toMatchObject({ place: "cloud" });
				} finally {
					await server.close();
				}
			},
			{ repos: ["move-app"], ...options, env: moveQuestionEnv },
		));
