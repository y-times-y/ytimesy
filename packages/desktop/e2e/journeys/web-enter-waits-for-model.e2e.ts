import { expect, inject, test } from "vitest";
import { journey } from "../harness";
import { WebPage } from "../web";

const context = inject("e2e");

// The browser reads the person's computers every 30 seconds. One read without
// the chat's model refused the Enter with a line that left with the next read:
// the message stayed in the box, Send looked ready, and nothing was sent.
test("from the web, a message sent while one read of the computers lacks the chat's model goes by itself once the model is back, once", () =>
	journey(
		context,
		"web-enter-waits-for-model",
		async (app) => {
			let web: WebPage | null = null;
			try {
				await app.addProjectFromFolder();
				const chat = await app.startChat("Write the release notes", {
					folder: "shop-app",
				});
				await app.waitForReply(chat.chatId, "Write the release notes");
				web = await WebPage.open(context);
				let missing = false;
				let missed = 0;
				await web.page.route("**/_serverFn/**", async (route) => {
					const response = await route.fetch().catch(() => null);
					if (!response) return route.abort().catch(() => undefined);
					const body = await response.text();
					// Only the computers list says who may start chats and what a computer offers.
					if (
						!missing ||
						!body.includes("remoteStarts") ||
						!body.includes("providers")
					)
						return route.fulfill({ response, body });
					missed++;
					// The computer offers another provider's models, not the chat's.
					return route.fulfill({
						response,
						body: body.replaceAll('"anthropic"', '"openai"'),
					});
				});
				await web.openComputerChat(chat.chatId, "Write the release notes");
				expect(await web.shows("Echo: Write the release notes")).toBe(true);

				missing = true;
				const read = await web.until(
					() => Promise.resolve(missed),
					(count) => count > 0,
					45_000,
				);
				expect(read.last, "a read without the model").toBeGreaterThan(0);
				app.model.sent.add("Add a changelog");
				await web.send("Add a changelog");
				expect(
					await web.shows("Connect a plan to run it"),
					"the page says why it did not go",
				).toBe(true);
				missing = false;
				expect(
					await web.shows("Echo: Add a changelog"),
					"it goes by itself once the model is back",
				).toBe(true);
				expect(
					(await web.userMessages()).filter((text) =>
						text.includes("Add a changelog"),
					),
					"sent once",
				).toHaveLength(1);
			} catch (error) {
				await web?.keepEvidence("web-enter-waits-for-model");
				throw error;
			} finally {
				await web?.close();
			}
		},
		{ repos: ["shop-app"] },
	));
