import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { connectChatGptPlan } from "../cloud-plan";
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

// Found 2026-12-22: after a chat moved to the cloud, the app's window kept its
// toggle on "This computer" (a list of this computer's chats read just before
// the move), and the next message in that same open chat was refused: "Session
// is not in this project." Only a reload helped.

/** The toggle says Cloud this soon after the server holds the chat. */
const SOON_MS = 2_000;
const TOGGLE = `(document.querySelector('[data-kind=chat-place] [role=radio][aria-checked=true]')?.textContent ?? '').trim()`;
const SHOWS = (text: string) =>
	`document.body.innerText.includes(${JSON.stringify(text)})`;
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

for (const [source, label, options] of [
	["claude-code", "Claude Code", { claudeCode: true }],
	["anthropic", "an API key", {}],
] as const)
	test(`a chat on ${label} that moved to the cloud says Cloud at once, keeps its closing message on screen, and takes the next message in the same open chat`, () =>
		journey(
			context,
			`moved-chat-next-${source}`,
			async (app) => {
				const server = await serverOf(context);
				let undoPlan: (() => Promise<void>) | null = null;
				const page = <T>(code: string) => app.c.eval<T>(code, false);
				try {
					await readyToMove(app, server, "move-app");
					app.model.script = movingModel;
					// The person's plan is connected: its model is what the composer can
					// offer once the chat is in the cloud.
					undoPlan = await connectChatGptPlan(context, "gpt-6.1-terra");
					// One person has GitHub connected, the other has not: a chat already on
					// its pushed branch needs none, so both can send.
					if (source === "claude-code")
						await server.client.query(
							`insert into github_connection(user_id,github_user_id,encrypted_credentials)
							 select user_id,'1','x' from agent_session order by created_at limit 1
							 on conflict do nothing`,
						);
					await app.reload();
					const first = "Say hello to the team";
					const { chatId } = await app.startChatInAddedFolder(first, {
						source,
					});
					await app.waitForReply(chatId, first);
					await clickPlace(app, "Cloud");
					await eventually(() => page<boolean>(SHOWS(PLAN_SHOWN)), "the plan");
					await app.waitForState(chatId, "idle");
					expect(await page<string>(TOGGLE)).toBe("This computer");
					await app.send(YES);
					await eventually(() => moveQuestions(app).length, "the question");
					// The page has just read this computer's list, as it does every few seconds.
					await page(
						"window.dispatchEvent(new Event('ytimesy:local-entries-changed'))",
					);
					await delay(300);
					answerMove(app, true);
					await eventually(
						async () => (await server.items(chatId)).length,
						"the chat on the server",
					);
					await eventually(
						async () => (await page<string>(TOGGLE)) === "Cloud",
						"the toggle on Cloud",
						SOON_MS,
					);
					// The folder is right here: the way back says it is not there yet, not
					// "Add this project's folder on this computer."
					expect(
						await page<string>(
							"[...document.querySelectorAll('[data-kind=chat-place] [role=radio]')].find(e => e.textContent.trim() === 'This computer')?.title ?? ''",
						),
					).toBe("This chat cannot move back to a computer yet.");
					// The closing message exists only on this computer: it stays on screen
					// while the person reads it.
					await eventually(
						() => page<boolean>(SHOWS(MOVED)),
						"the closing message",
					);
					for (let look = 0; look < 16; look++) {
						// Coming back to the window reads the open chat again.
						if (look === 4)
							await page(
								"document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus'))",
							);
						await delay(500);
						expect(await page<string>(TOGGLE), "the toggle later").toBe(
							"Cloud",
						);
						expect(await page<boolean>(SHOWS(MOVED)), "still on screen").toBe(
							true,
						);
					}
					await eventually(() => page<boolean>(PICK_TERRA), "a cloud model");
					expect(await page<boolean>(SHOWS(MOVED)), "until it is sent").toBe(
						true,
					);
					const next = "Now add a changelog";
					const asked = app.model.requests.length;
					await app.send(next);
					await eventually(
						async () =>
							(await server.items(chatId)).some((item) => item.text === next),
						"the next message on the server",
						15_000,
					);
					// The page is with the chat where it is now: its message shows, the
					// address is the chat's, and this computer ran nothing.
					await delay(3000);
					expect(await page<boolean>(SHOWS(next)), "it shows").toBe(true);
					expect(await page<string>(TOGGLE)).toBe("Cloud");
					expect(await app.path()).toContain(chatId);
					expect(
						app.model.requests
							.slice(asked)
							.filter((request) => request.lastUser.includes(next)),
						"the next message ran on this computer",
					).toEqual([]);
					const { toasts, pageErrors } = await app.problems();
					expect(toasts).toEqual([]);
					expect(pageErrors).toEqual([]);
				} finally {
					await server.client.query(
						"delete from github_connection where github_user_id='1' and encrypted_credentials='x'",
					);
					await undoPlan?.();
					await server.close();
				}
			},
			{ repos: ["move-app"], ...options, env: moveQuestionEnv },
		));
