import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import {
	CLAUDE_BACKGROUND_TASK,
	CLAUDE_SLOW_EXIT,
	type Desktop,
	journey,
} from "../harness";

const context = inject("e2e");

// Release smoke on real Claude Code (2026-12-21): a chat whose turn had left a
// tracked background command running (`sleep 600`, the answer said "running in
// the background") was stopped; a message sent as soon as the chat read idle
// was never answered: no turn, no error, no toast. With 3 s between Stop and
// the send it was answered.

const STOP = `document.querySelector('button.session-send[aria-label="Stop"]')`;
/** The chat shows an assistant message with this text (the turn may still be running). */
async function says(app: Desktop, text: string, timeoutMs: number) {
	const end = Date.now() + timeoutMs;
	while (Date.now() < end) {
		const found = await app.c
			.eval<boolean>(
				`[...document.querySelectorAll('[data-role=assistant]')].some(e => e.innerText.includes(${JSON.stringify(text)}))`,
				false,
			)
			.catch(() => false);
		if (found) return true;
		await delay(400);
	}
	return false;
}
const stopShown = (app: Desktop) =>
	app.c
		.eval<boolean>(`Boolean(${STOP}?.getClientRects().length)`, false)
		.catch(() => false);

for (const [name, pause] of [
	// The old turn takes 4 s to end (CLAUDE_SLOW_EXIT): 1.5 s is while it still ends, 6 s after.
	["1.5 s", 1500],
	["6 s", 6000],
] as const) {
	test(`Claude Code, a background command left running: a message sent ${name} after Stop is answered`, () =>
		journey(
			context,
			`send-after-stop-bg-${pause}`,
			async (app) => {
				await app.addProjectFromFolder();
				// The CLI answers at once and leaves a task running (as the real one does with
				// a long command): its second answer comes only when the task ends, here never.
				const ask = `${CLAUDE_BACKGROUND_TASK} ${CLAUDE_SLOW_EXIT} start the long command ${name}`;
				let release = () => {};
				const gate = new Promise<void>((done) => {
					release = done;
				});
				app.model.script = (request) =>
					request.lastUser.includes("Background task finished")
						? { text: "The task ended.", until: gate }
						: (undefined as never);
				const { chatId } = await app.startChat(ask, {
					source: "claude-code",
				});
				expect(
					await says(app, `Echo: ${ask}`, 60_000),
					"the first answer",
				).toBe(true);
				// The background command keeps the chat showing as running.
				const end = Date.now() + 20_000;
				while (!(await stopShown(app)) && Date.now() < end) await delay(300);
				const showedRunning = await stopShown(app);
				console.log(
					`[bg-stop] ${name}: Stop shown while the command runs: ${showedRunning}`,
				);
				if (showedRunning) await app.c.eval(`${STOP}?.click()`, false);
				// The page shows the stop at once; a person's next message comes a moment later.
				const stopped = Date.now() + 20_000;
				while ((await stopShown(app)) && Date.now() < stopped) await delay(50);
				await delay(pause);

				const next = `Say hello ${name}`;
				await app.send(next);
				const answered = await says(app, `Echo: ${next}`, 45_000);
				const state = (await app.chats()).find((c) => c.id === chatId)?.state;
				if (!answered) await app.shot(`dropped-${name.replace(/ /g, "-")}`);
				expect(
					answered,
					`the message sent ${name} after Stop was never answered (store ${state}, Stop shown ${await stopShown(app)}, toasts ${JSON.stringify((await app.problems()).toasts)})`,
				).toBe(true);
				expect((await app.problems()).toasts).toEqual([]);
				release();
			},
			{ repos: ["bg-shop"], claudeCode: true },
		));
}

// Release smoke (2026-12-21): a command the person stopped with Stop was shown
// as a failed tool call ("Ran sleep 600 Failed"). The CLI answers the killed
// call with an error result; a stop is not a failure.
test("Claude Code: a command stopped with Stop is not shown as Failed", () =>
	journey(
		context,
		"stopped-command-not-failed",
		async (app) => {
			await app.addProjectFromFolder();
			const ask = "Run the long command to stop";
			app.model.script = (request) =>
				request.lastUser.includes(ask) && request.toolsSince === 0
					? {
							tool: {
								name: "Bash",
								input: { command: "sleep 600" },
							},
						}
					: (undefined as never);
			const { chatId } = await app.startChat(ask, { source: "claude-code" });
			const card = `document.querySelector('.session-activity[data-kind="commandExecution"], .session-activity[data-kind="dynamicToolCall"]')`;
			const end = Date.now() + 30_000;
			while (!(await stopShown(app)) && Date.now() < end) await delay(200);
			await delay(1000);
			await app.c.eval(`${STOP}?.click()`, false);
			await app.waitForState(chatId, "idle", 30_000).catch(async (error) => {
				await app.shot("stopped-command-not-idle");
				throw error;
			});
			await delay(1500);
			// The finished turn's steps sit under "Worked": open them.
			await app.c.eval(
				`[...document.querySelectorAll('button, summary')].find((e) => /^Worked/.test(e.textContent.trim()))?.click()`,
				false,
			);
			await delay(1000);
			const shown = await app.c.eval<{ status: string | null; label: string }>(
				`({ status: ${card}?.getAttribute('data-status') ?? null, label: (${card}?.querySelector('.session-activity-status')?.textContent ?? '').trim() })`,
				false,
			);
			console.log("[stopped-card]", JSON.stringify(shown));
			await app.shot("stopped-command");
			expect(shown.status, "the command's card is there").not.toBeNull();
			expect(shown, "the stopped command's card").toEqual({
				status: expect.not.stringMatching(/failed/),
				label: "",
			});
		},
		{ repos: ["stop-shop"], claudeCode: true },
	));
