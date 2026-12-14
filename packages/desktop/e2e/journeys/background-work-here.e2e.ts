import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { CLAUDE_BACKGROUND_TASK, type Desktop, journey } from "../harness";

const context = inject("e2e");

// A person's report (desktop beta.6, local-only mode): a chat on This computer
// still had work running in the background (a command its agent started), but
// the app showed nothing running, so it looked finished; the web shows that
// work ("background running" in the agents list). And once everything had
// ended, the chat took no message at all.

/** The summary line of the open chat's agents list ("1 agent · 1 background running"), if it shows. */
function agentsList(app: Desktop) {
	return app.c.eval<string>(
		`(document.querySelector('.agent-panel .agent-panel-summary')?.textContent ?? '').trim().slice(0, 300)`,
		false,
	);
}

test("a command left running in the background shows as running, a message sent meanwhile is taken, and after it ends the chat takes the next message", () =>
	journey(
		context,
		"background-work-here",
		async (app) => {
			await app.addProjectFromFolder();
			const ask = "Start the slow build in the background";
			// The model starts a command that runs ~15 s in the background, then answers.
			app.model.script = (request) =>
				request.lastUser.includes(ask) && request.toolsSince === 0
					? {
							tool: {
								// The lean surface every model uses here (bash, `background`).
								name: "bash",
								input: { command: "sleep 15; echo built", background: true },
							},
						}
					: undefined;
			const { chatId } = await app.startChat(ask);
			await app.waitForReply(chatId, ask);
			const ended = Date.now();

			// Every check is noted, so one run shows each part that is wrong.
			const wrong: string[] = [];

			// While the command runs, the app says so, as the web does.
			let shown = "";
			while (Date.now() - ended < 8_000) {
				shown = await agentsList(app);
				if (/background running/i.test(shown)) break;
				await delay(300);
			}
			if (!/background running/i.test(shown))
				wrong.push(`while it runs the agents list says "${shown}"`);

			// A message typed meanwhile is taken: no error, it runs.
			const during = "Sent while the build runs";
			await app.send(during);
			await delay(2000);
			const early = (await app.problems()).toasts;
			if (early.length)
				wrong.push(`sending while it runs: ${early.join(" | ")}`);
			await app
				.waitForReply(chatId, during, 60_000)
				.catch((error: Error) =>
					wrong.push(`the message sent while it runs: ${error.message}`),
				);

			// The command ends: within seconds nothing shows as running.
			while (Date.now() - ended < 20_000) await delay(500);
			let still = await agentsList(app);
			const exited = Date.now();
			while (Date.now() - exited < 15_000) {
				still = await agentsList(app);
				if (!/background running/i.test(still)) break;
				await delay(500);
			}
			if (/background running/i.test(still))
				wrong.push(
					`15 s after the command ended the agents list says "${still}"`,
				);
			await app
				.waitForState(chatId, "idle", 60_000)
				.catch((error: Error) => wrong.push(error.message));
			await delay(3000);

			// Everything has ended: the chat takes the next message.
			const after = "Sent after everything ended";
			await app.send(after);
			await app
				.waitForReply(chatId, after, 60_000)
				.catch((error: Error) =>
					wrong.push(`the message sent after the end: ${error.message}`),
				);
			const { toasts, pageErrors } = await app.problems();
			if (toasts.length) wrong.push(`toasts: ${toasts.join(" | ")}`);
			if (pageErrors.length)
				wrong.push(`page errors: ${pageErrors.join(" | ")}`);
			expect(wrong).toEqual([]);
		},
		{ repos: ["build-app"] },
	));

// The same on Claude Code (its own CLI): a task it leaves in the background
// keeps the CLI running after its first answer, and it answers again when the
// task ends (the real CLI 2.1 does this in print mode).
test("Claude Code: a task left in the background shows the chat as working, a message sent meanwhile waits and runs after, and after the end the chat takes the next message", () =>
	journey(
		context,
		"background-work-claude-code",
		async (app) => {
			await app.addProjectFromFolder();
			const wrong: string[] = [];
			const release = app.model.hold("Background task finished");
			try {
				const ask = `Run the checks ${CLAUDE_BACKGROUND_TASK}`;
				const { chatId } = await app.startChat(ask, { source: "claude-code" });
				// Its first answer shows while the task still runs.
				await new Promise((done) => setTimeout(done, 4000));
				const stop = await app.c.eval<boolean>(
					`Boolean(document.querySelector('button.session-send[aria-label="Stop"]')?.getClientRects().length)`,
					false,
				);
				const group = await app.groupOf(chatId);
				const list = await agentsList(app);
				if (!stop && group !== "working" && !/background running/i.test(list))
					wrong.push(
						`while the task runs the chat shows nothing running (row: ${group}, agents list: "${list}")`,
					);

				const during = "Sent while the task runs";
				await app.send(during);
				await delay(2500);
				const early = (await app.problems()).toasts;
				if (early.length)
					wrong.push(`sending while the task runs: ${early.join(" | ")}`);
				if (app.model.requestsFor(during).length)
					wrong.push("the message sent meanwhile ran before the task ended");
				release();
				await app
					.waitForReply(chatId, during, 60_000)
					.catch((error: Error) =>
						wrong.push(`the message sent meanwhile: ${error.message}`),
					);
				await app
					.waitForState(chatId, "idle", 30_000)
					.catch((error: Error) => wrong.push(error.message));
				await delay(2000);
				const after = "Sent after everything ended";
				await app.send(after);
				await app
					.waitForReply(chatId, after, 60_000)
					.catch((error: Error) =>
						wrong.push(`the message sent after the end: ${error.message}`),
					);
				const { toasts, pageErrors } = await app.problems();
				if (toasts.length) wrong.push(`toasts: ${toasts.join(" | ")}`);
				if (pageErrors.length)
					wrong.push(`page errors: ${pageErrors.join(" | ")}`);
			} finally {
				release();
			}
			expect(wrong).toEqual([]);
		},
		{ repos: ["checks-app"], claudeCode: true },
	));
