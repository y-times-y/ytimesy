import { expect, inject, test } from "vitest";
import { knownBugJourney } from "../harness";

const context = inject("e2e");

// Known bug: the model changes after switching threads (the composer shows, and
// a send uses, the other chat's model). Being fixed by pull request #330:
// https://github.com/y-times-y/ytimesy/pull/330
// When that fix lands this test turns red: change `test.fails` to `test`.
test.fails("chat A on model X, chat B on model Y: switching A, B, A keeps each chat's model, and a send from A goes on X, after a reload and a restart too", () =>
	knownBugJourney(
		context,
		"model-per-chat",
		"model changes after switching threads (#330)",
		async (app, bugCheck) => {
			await app.addProjectFromFolder();
			const a = await app.startChat("Alpha first", { model: 0 });
			await app.waitForReply(a.chatId, "Alpha first");
			const x = await app.composerModel();
			const b = await app.startChat("Bravo first", { model: 1 });
			await app.waitForReply(b.chatId, "Bravo first");
			const y = await app.composerModel();
			const modelX = app.model.requestsFor("Alpha first")[0]?.model;
			const modelY = app.model.requestsFor("Bravo first")[0]?.model;
			// The two chats really are on two models.
			expect(x).not.toBe(y);
			expect(modelX).toBeTruthy();
			expect(modelX).not.toBe(modelY);

			const shown: string[] = [];
			for (const [chat, expected] of [
				[a.chatId, x],
				[b.chatId, y],
				[a.chatId, x],
			] as const) {
				await app.openThread(chat);
				const model = await app.composerModel();
				shown.push(model);
				bugCheck(
					model === expected,
					`switching shows ${shown.join(", ")}; expected ${x}, ${y}, ${x}`,
				);
			}
			await app.send("Alpha second");
			await app.waitForReply(a.chatId, "Alpha second");
			const second = app.model.requestsFor("Alpha second")[0]?.model;
			bugCheck(
				second === modelX,
				`a send from A went on ${second}, not ${modelX}`,
			);

			// They reload while B is open, then go to A.
			await app.openThread(b.chatId);
			await app.reload();
			await app.openThread(a.chatId);
			const afterReload = await app.composerModel();
			bugCheck(
				afterReload === x,
				`after a reload A shows ${afterReload}, not ${x}`,
			);

			// They quit with B open, start the app again and go to A.
			await app.openThread(b.chatId);
			await app.restart();
			await app.openThread(a.chatId);
			const afterRestart = await app.composerModel();
			bugCheck(
				afterRestart === x,
				`after a restart A shows ${afterRestart}, not ${x}`,
			);
			await app.send("Alpha third");
			await app.waitForReply(a.chatId, "Alpha third");
			const third = app.model.requestsFor("Alpha third")[0]?.model;
			bugCheck(
				third === modelX,
				`after a restart a send from A went on ${third}, not ${modelX}`,
			);
		},
		{ repos: ["stick-app"] },
	));
