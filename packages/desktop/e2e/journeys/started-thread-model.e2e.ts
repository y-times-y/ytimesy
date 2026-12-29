import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";

const context = inject("e2e");

// The owner's bug (2026-12-26): the Super agent started a thread on Opus 5.6
// and it ran on Opus 5.6, but the opened thread showed GPT 6.3 Astra, the last
// model picked in another chat, and a message sent there would have run on it.
test("a thread the Super agent started opens on the model it runs on, not the last one picked elsewhere, and a message there runs on it", () =>
	journey(
		context,
		"started-thread-model",
		async (app) => {
			const project = await app.addProjectFromFolder();
			const ask = "Start a thread for the footer";
			const brief = "Add a footer with the year";
			app.model.script = (request) =>
				request.lastUser.includes(ask) && request.toolsSince === 0
					? {
							tool: { name: "start_thread", input: { title: "Footer", brief } },
						}
					: undefined;
			await app.openSuperAgent(project.id);
			await app.pickModel(0);
			const own = await app.composerModel();
			await app.send(ask);
			let thread: { id: string; state: string } | undefined;
			for (let i = 0; i < 120 && thread?.state !== "idle"; i++) {
				thread = (await app.chats()).find(
					(chat) =>
						chat.role !== "y2" &&
						chat.id !== project.y2ChatId &&
						(chat.title ?? "").includes("Footer"),
				);
				await delay(500);
			}
			expect(thread?.state, "the started thread ran").toBe("idle");
			const threadId = thread?.id as string;
			const ranOn = app.model.requests.find((r) => r.lastUser.includes(brief));
			expect(ranOn?.model).toBeTruthy();

			// The person picks another model in another chat, then opens the thread.
			const other = await app.startChat("Something else", { model: 1 });
			await app.waitForReply(other.chatId, "Something else");
			expect(other.model).not.toBe(own);
			await app.openThread(threadId);
			expect.soft(await app.composerModel(), "the opened thread").toBe(own);
			await app.send("And a link to the shop");
			await app.waitForReply(threadId, "And a link to the shop");
			expect(
				app.model.requestsFor("And a link to the shop")[0]?.model,
				"a message sent in it",
			).toBe(ranOn?.model);
		},
		{ repos: ["shop-app"] },
	));
