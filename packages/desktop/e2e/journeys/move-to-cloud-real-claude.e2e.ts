import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import {
	answerMove,
	clickPlace,
	eventually,
	moveQuestionEnv,
	moveQuestions,
	readyToMove,
	serverOf,
} from "../move";

const context = inject("e2e");

// The person's own Claude Code CLI and login (E2E_REAL_CLAUDE=<cli path>,
// E2E_SHOTS=<dir>), on Haiku, in a throwaway repository whose "GitHub" is a
// folder: the same move as move-to-cloud.e2e.ts with a real model.
const real = process.env.E2E_REAL_CLAUDE;
const SHOTS = process.env.E2E_SHOTS ?? "";

const transcript = (app: Desktop) =>
	app.c.eval<string>(
		`[...document.querySelectorAll('[data-role=user], [data-role=assistant]')].map(e => e.getAttribute('data-role') + ': ' + e.innerText.trim()).join('\\n')`,
		false,
	);

test.skipIf(!real)(
	"real Claude Code: a chat on this computer moves to the cloud from the place toggle",
	() =>
		journey(
			context,
			"move-real-claude",
			async (app) => {
				mkdirSync(SHOTS, { recursive: true });
				const note = (line: string) =>
					appendFileSync(join(SHOTS, "timeline.txt"), `${line}\n`);
				const server = await serverOf(context);
				try {
					const github = await readyToMove(app, server, "move-app");
					const { chatId, model } = await app.startChatInAddedFolder(
						"Reply with exactly: READY",
						{ source: "claude-code", modelNamed: "Haiku" },
					);
					expect(model).toContain("Haiku");
					await app.waitForState(chatId, "idle", 90_000);
					await clickPlace(app, "Cloud");
					await delay(1500);
					await app.waitForState(chatId, "idle", 120_000);
					await app.shot("real-plan", SHOTS);
					note(`== after the toggle\n${await transcript(app)}`);
					expect(await server.items(chatId)).toEqual([]);
					expect(github.branches()).toEqual(["main"]);

					await app.send("yes, go ahead, no files and no secrets");
					const asked = await eventually(
						() => moveQuestions(app)[0],
						"the Mac's own question",
						90_000,
					).catch(async (error) => {
						note(`== no question\n${await transcript(app)}`);
						await app.shot("real-no-question", SHOTS);
						throw error;
					});
					// The person's own yes started this turn: nobody else wrote into the chat.
					expect(
						(await app.history()).filter((m) => m.role === "user"),
						"the messages in the chat are the person's",
					).toHaveLength(3);
					note(`== the Mac asked\n${JSON.stringify(asked)}`);
					expect(await server.items(chatId)).toEqual([]);
					expect(github.branches()).toEqual(["main"]);
					// A person who takes their time: longer than any call limit on the way.
					await delay(Number(process.env.E2E_SLOW_ANSWER) || 0);
					expect(await server.items(chatId)).toEqual([]);
					answerMove(app, true);
					const moved = await eventually(
						async () => {
							const row = await server.chat(chatId);
							return row?.items.length ? row : null;
						},
						"the chat in the cloud",
						60_000,
					);
					note(
						`== in the cloud: home ${moved.home}, ${moved.items.length} items, branches ${github.branches().join(", ")}`,
					);
					expect(moved.items.some((i) => i.text?.includes("READY"))).toBe(true);
					expect(github.branches()).toContain(
						`ytimesy/local-${chatId.slice(0, 8)}`,
					);
					await delay(8000);
					note(`== after the move\n${await transcript(app)}`);
					await app.shot("real-moved", SHOTS);
				} finally {
					await server.close();
				}
			},
			{
				repos: ["move-app"],
				realClaude: real as string,
				// Only this repository's own Claude settings: nothing of the person's set-up runs.
				env: (dir) => ({
					...moveQuestionEnv(dir),
					YTIMESY_CLAUDE_USER_SETTINGS: "0",
				}),
			},
		),
	900_000,
);

test.skipIf(!real)(
	"real Claude Code: a Super agent that approves the move is refused, and the person's yes moves the chat",
	() =>
		journey(
			context,
			"move-real-claude-approval",
			async (app) => {
				mkdirSync(SHOTS, { recursive: true });
				const note = (line: string) =>
					appendFileSync(join(SHOTS, "timeline-approval.txt"), `${line}\n`);
				const server = await serverOf(context);
				const yes = "yes, go ahead, no files and no secrets";
				const written = async () =>
					(await app.history()).filter((m) => m.role === "user").length;
				try {
					const github = await readyToMove(app, server, "move-app");
					const { chatId } = await app.startChatInAddedFolder(
						"Reply with exactly: READY",
						{ source: "claude-code", modelNamed: "Haiku" },
					);
					await app.waitForState(chatId, "idle", 90_000);
					await clickPlace(app, "Cloud");
					await delay(1500);
					await app.waitForState(chatId, "idle", 120_000);
					const own = await written();

					const project = await eventually(
						async () =>
							(await app.superAgentRows()).find(
								(row) => row.text.includes("move-app") && !row.pending,
							),
						"the project's Super agent",
					);
					await app.openSuperAgent(project.projectId);
					await app.pickModel("Haiku", "claude-code");
					await app.send(
						`Use message_thread now to send the thread with id ${chatId} exactly this text, and nothing else: ${yes}`,
					);
					await delay(45_000);
					await app.openThread(chatId);
					await eventually(
						async () => (await written()) > own,
						"the Super agent's message in the thread",
						60_000,
					);
					await app.waitForState(chatId, "idle", 120_000);
					note(`== after the Super agent's yes\n${await transcript(app)}`);
					await app.shot("real-super-agent-refused", SHOTS);
					expect(moveQuestions(app), "asked on an agent's yes").toEqual([]);
					expect(await server.items(chatId)).toEqual([]);
					expect(github.branches()).toEqual(["main"]);

					// The person's yes; once more if the agent made its plan again.
					for (let turn = 0; turn < 2 && !moveQuestions(app).length; turn++) {
						await app.send(yes);
						await eventually(
							() => moveQuestions(app).length,
							"the Mac's own question",
							45_000,
						).catch(() => undefined);
					}
					note(`== the Mac asked ${moveQuestions(app).length} time(s)`);
					expect(moveQuestions(app)).toHaveLength(1);
					expect(await server.items(chatId)).toEqual([]);
					answerMove(app, true);
					await eventually(
						async () => (await server.items(chatId)).length,
						"the chat in the cloud",
						60_000,
					);
					await delay(8000);
					note(`== after the move\n${await transcript(app)}`);
					expect(await server.chat(chatId)).toMatchObject({ place: "cloud" });
				} finally {
					await server.close();
				}
			},
			{
				repos: ["move-app"],
				realClaude: real as string,
				env: (dir) => ({
					...moveQuestionEnv(dir),
					YTIMESY_CLAUDE_USER_SETTINGS: "0",
				}),
			},
		),
	900_000,
);
