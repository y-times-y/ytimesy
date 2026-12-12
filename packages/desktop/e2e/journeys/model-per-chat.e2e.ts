import { expect, inject, test } from "vitest";
import { journey } from "../harness";

const context = inject("e2e");

// A person's report, fixed by pull request #330
// (https://github.com/y-times-y/ytimesy/pull/330): the model changed after
// switching threads (the composer showed, and a send used, the other chat's model).
test("chat A on model X, chat B on model Y: switching A, B, A keeps each chat's model, and a send from A goes on X, after a reload and a restart too", () =>
	journey(
		context,
		"model-per-chat",
		async (app) => {
			await app.addProjectFromFolder();
			const a = await app.startChat("Alpha first", { model: 0 });
			await app.waitForReply(a.chatId, "Alpha first");
			const x = a.model;
			expect(await app.composerModel(), "A after its reply").toBe(x);
			const b = await app.startChat("Bravo first", { model: 1 });
			await app.waitForReply(b.chatId, "Bravo first");
			const y = b.model;
			expect.soft(await app.composerModel(), "B after its reply").toBe(y);
			const modelX = app.model.requestsFor("Alpha first")[0]?.model;
			const modelY = app.model.requestsFor("Bravo first")[0]?.model;
			// The two chats really are on two models.
			expect(y).not.toBe(x);
			expect(modelX).toBeTruthy();
			expect(modelX).not.toBe(modelY);

			for (const [chat, expected, step] of [
				[a.chatId, x, "switch to A"],
				[b.chatId, y, "switch to B"],
				[a.chatId, x, "back to A"],
			] as const) {
				await app.openThread(chat);
				expect.soft(await app.composerModel(), step).toBe(expected);
			}
			await app.send("Alpha second");
			await app.waitForReply(a.chatId, "Alpha second");
			expect(
				app.model.requestsFor("Alpha second")[0]?.model,
				"a send from A",
			).toBe(modelX);

			// They reload while B is open, then go to A.
			await app.openThread(b.chatId);
			await app.reload();
			await app.openThread(a.chatId);
			expect.soft(await app.composerModel(), "A after a reload").toBe(x);

			// They quit with B open, start the app again and go to A.
			await app.openThread(b.chatId);
			await app.restart();
			await app.openThread(a.chatId);
			expect.soft(await app.composerModel(), "A after a restart").toBe(x);
			await app.send("Alpha third");
			await app.waitForReply(a.chatId, "Alpha third");
			expect(
				app.model.requestsFor("Alpha third")[0]?.model,
				"a send from A after a restart",
			).toBe(modelX);
		},
		{ repos: ["stick-app"] },
	));
