import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";

const context = inject("e2e");

// The reported failure (desktop beta.8): chats on this computer showed as
// running for hours with nothing happening, and the messages behind them
// never started. A turn that goes silent (here a model that never answers,
// with the silence bound shortened for the run) is ended as failed with a
// plain line in the chat, the chat is idle again and the next message runs.
test("a turn that goes silent ends with a plain reason, and the next message is answered", () =>
	journey(
		context,
		"silent-turn-ends",
		async (app) => {
			await app.addProjectFromFolder();
			// Never released until the end: the model "thinks" forever.
			const release = app.model.hold("Summarize the changelog");
			const thread = await app.startChat("Summarize the changelog", {
				folder: "shop-app",
			});
			await app.waitForState(thread.chatId, "running", 30_000);
			// Not running for good: ended by the app, not by the model.
			const until = Date.now() + 40_000;
			let state = "running";
			while (state === "running" && Date.now() < until) {
				await delay(500);
				state =
					(await app.chats()).find((c) => c.id === thread.chatId)?.state ??
					"running";
			}
			expect(state, "the chat still runs after the silence bound").not.toBe(
				"running",
			);
			const text = await app.c.eval<string>(`document.body.innerText`, false);
			expect(text).toContain("stopped answering");
			release();
			await app.send("Are you there");
			// The ended message goes to the model with this one, so the reply is
			// looked for by its place, not its words.
			const answered = async () => {
				const history = await app.history();
				const at = history.findIndex((m) => m.text === "Are you there");
				return (
					at >= 0 && history.slice(at + 1).some((m) => m.role === "assistant")
				);
			};
			const by = Date.now() + 60_000;
			while (!(await answered()) && Date.now() < by) await delay(500);
			expect(await answered(), JSON.stringify(await app.history())).toBe(true);
			await app.waitForState(thread.chatId, "idle", 30_000);
		},
		{
			repos: ["shop-app"],
			env: () => ({ YTIMESY_DEV_TURN_SILENT_MS: "4000" }),
		},
	));
