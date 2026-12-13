import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";
import { WebPage } from "../web";

const context = inject("e2e");

// The owner's report of 2026-12-12, on the live site: in a browser, a chat that
// runs on their Mac did not switch models from the composer's picker. The app
// on the computer (hidden, paired to the local stack, scripted model) holds the
// chats; a browser tab of the same person opens one and switches its model.
test("from the web, a person switches the model of a chat on the computer: the picker shows it, the next send runs on it there, and it holds after a reload, after another chat, and in the app", () =>
	journey(
		context,
		"web-model-switch",
		async (app) => {
			let web: WebPage | null = null;
			try {
				await app.addProjectFromFolder();
				const other = await app.startChat("Plan the launch", {
					folder: "shop-app",
				});
				await app.waitForReply(other.chatId, "Plan the launch");
				const chat = await app.startChat("Write the release notes", {
					folder: "shop-app",
					model: 0,
				});
				await app.waitForReply(chat.chatId, "Write the release notes");
				const first = app.model.requestsFor("Write the release notes")[0]
					?.model;
				const appModels = await app.modelChoices();
				expect(appModels.length, "the key lists two models").toBeGreaterThan(1);

				web = await WebPage.open(context);
				const errorsAtLoad = web.pageErrors.length;
				await web.openComputerChat(chat.chatId, "Write the release notes");
				expect(
					await web.shows("Echo: Write the release notes"),
					"the transcript read from the computer",
				).toBe(true);
				// The picker opens on the computer's own list, on the chat's model.
				expect(await web.modelChoices(), "the computer's models").toEqual(
					appModels,
				);
				expect
					.soft(await web.composerModel(), "the chat's model before")
					.toBe(appModels[0]);

				const chosen = await web.pickModel(1);
				expect(chosen).toBe(appModels[1]);
				const shown = await web.until(
					() => web?.composerModel() ?? Promise.resolve(""),
					(label) => label === chosen,
					5_000,
				);
				expect
					.soft(shown.last, "the picker shows the model picked")
					.toBe(chosen);
				// It still shows it a moment later (nothing puts the old one back).
				await delay(3_000);
				expect
					.soft(await web.composerModel(), "the pick a moment later")
					.toBe(chosen);

				app.model.sent.add("Add a changelog");
				await web.send("Add a changelog");
				expect(
					await web.shows("Echo: Add a changelog"),
					"the reply, live in the browser",
				).toBe(true);
				const used = app.model.requestsFor("Add a changelog")[0]?.model;
				expect(used, "the send ran on the computer").toBeTruthy();
				expect
					.soft(used, "the send from the browser runs on the model picked")
					.not.toBe(first);

				// A reload, then the chat again.
				await web.reload();
				await web.openComputerChat(chat.chatId, "Write the release notes");
				await web.shows("Echo: Add a changelog");
				expect
					.soft(await web.composerModel(), "the model after a reload")
					.toBe(chosen);

				// Another chat, then back.
				await web.openComputerChat(other.chatId, "Plan the launch");
				await web.shows("Echo: Plan the launch");
				expect
					.soft(await web.composerModel(), "the other chat keeps its own model")
					.toBe(appModels[0]);
				await web.openComputerChat(chat.chatId, "Write the release notes");
				await web.shows("Echo: Add a changelog");
				expect
					.soft(await web.composerModel(), "the model after another chat")
					.toBe(chosen);
				app.model.sent.add("Add the tests");
				await web.send("Add the tests");
				expect(await web.shows("Echo: Add the tests")).toBe(true);
				expect
					.soft(
						app.model.requestsFor("Add the tests")[0]?.model,
						"a send after a reload and another chat",
					)
					.toBe(used);

				// The app on the computer shows the same model for the chat.
				await app.openThread(other.chatId);
				await app.openThread(chat.chatId);
				const inApp = await web.until(
					() => app.composerModel(),
					(label) => label === chosen,
					10_000,
				);
				expect.soft(inApp.last, "the app shows the model picked").toBe(chosen);

				expect
					.soft(
						(await web.toasts()).map((toast) => `${toast.type}: ${toast.text}`),
						"no toast in the browser",
					)
					.toEqual([]);
				expect
					.soft(web.pageErrors.slice(errorsAtLoad), "no page error")
					.toEqual([]);
			} catch (error) {
				await web?.keepEvidence("web-model-switch");
				throw error;
			} finally {
				await web?.close();
			}
		},
		{ repos: ["shop-app"] },
	));
