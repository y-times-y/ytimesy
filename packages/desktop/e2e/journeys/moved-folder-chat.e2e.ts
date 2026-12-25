import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { connectChatGptPlan, PICK_TERRA } from "../cloud-plan";
import { journey } from "../harness";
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

// The owner's report of 2026-12-24: a Claude Code chat in a project that is a
// folder on this computer moved to the cloud, and the next message in it was
// refused: "This project is a folder on this computer. Choose this computer to
// chat." The chat was in the cloud by then, so it could be sent to nowhere.

const TOGGLE = `(document.querySelector('[data-kind=chat-place] [role=radio][aria-checked=true]')?.textContent ?? '').trim()`;
const SHOWS = (text: string) =>
	`document.body.innerText.includes(${JSON.stringify(text)})`;
const REFUSED = SHOWS("This project is a folder on this computer");

for (const reloads of [false, true])
	test(`a chat in a folder project that moved to the cloud takes the next message ${reloads ? "after a reload" : "in the same open chat"}`, () =>
		journey(
			context,
			`moved-folder-chat-${reloads ? "reload" : "open"}`,
			async (app) => {
				const server = await serverOf(context);
				let undoPlan: (() => Promise<void>) | null = null;
				const page = <T>(code: string) => app.c.eval<T>(code, false);
				try {
					await readyToMove(app, server, "move-app");
					app.model.script = movingModel;
					undoPlan = await connectChatGptPlan(context, "gpt-6.1-terra");
					await server.client.query(
						`insert into github_connection(user_id,github_user_id,encrypted_credentials)
						 select user_id,'1','x' from agent_session order by created_at limit 1
						 on conflict do nothing`,
					);
					await app.reload();
					const project = await app.addProjectFromFolder();
					expect(project.id, "a project of this computer").toMatch(/^local-/);
					const first = "Say hello to the team";
					const { chatId } = await app.startChat(first, {
						folder: "move-app",
						source: "claude-code",
					});
					await app.waitForReply(chatId, first);
					await clickPlace(app, "Cloud");
					await eventually(() => page<boolean>(SHOWS(PLAN_SHOWN)), "the plan");
					await app.waitForState(chatId, "idle");
					await app.send(YES);
					await eventually(() => moveQuestions(app).length, "the question");
					answerMove(app, true);
					await eventually(
						async () => (await server.items(chatId)).length,
						"the chat on the server",
					);
					await eventually(
						async () => (await page<string>(TOGGLE)) === "Cloud",
						"the toggle on Cloud",
					);
					await eventually(
						() => page<boolean>(SHOWS(MOVED)),
						"the closing message",
					);
					if (reloads) await app.reload();
					await eventually(() => page<boolean>(PICK_TERRA), "a cloud model");
					const next = "Now add a changelog";
					const asked = app.model.requests.length;
					await app.send(next);
					await delay(1000);
					expect(await page<boolean>(REFUSED), "refused as a folder").toBe(
						false,
					);
					await eventually(
						async () =>
							(await server.items(chatId)).some((item) => item.text === next),
						"the next message on the server",
						15_000,
					);
					await delay(2000);
					expect(await page<boolean>(SHOWS(next)), "it shows").toBe(true);
					expect(await page<string>(TOGGLE)).toBe("Cloud");
					expect(await app.path()).toContain(chatId);
					expect(
						app.model.requests
							.slice(asked)
							.filter((request) => request.lastUser.includes(next)),
						"the next message ran on this computer",
					).toEqual([]);
				} finally {
					await server.client.query(
						"delete from github_connection where github_user_id='1' and encrypted_credentials='x'",
					);
					await undoPlan?.();
					await server.close();
				}
			},
			{ repos: ["move-app"], claudeCode: true, env: moveQuestionEnv },
		));
