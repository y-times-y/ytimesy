import { expect, inject, test } from "vitest";
import { journey } from "../harness";

const context = inject("e2e");

test("a person sends in a chat, opens another, comes back: history and model unchanged", () =>
	journey(
		context,
		"send-and-come-back",
		async (app) => {
			// They open their project folder and ask something in a new chat.
			await app.addProjectFromFolder();
			const a = await app.startChat("What does this project do?");
			await app.waitForReply(a.chatId, "What does this project do?");
			const modelInA = await app.composerModel();
			expect(modelInA).toContain(a.model);
			const historyOfA = await app.history();
			expect(historyOfA.map((m) => m.text)).toEqual([
				"What does this project do?",
				expect.stringContaining("Echo: What does this project do?"),
			]);

			// They start a second chat and get its reply.
			const b = await app.startChat("List the open issues");
			await app.waitForReply(b.chatId, "List the open issues");

			// They come back to the first chat: the same messages, the same model.
			await app.openThread(a.chatId);
			expect(await app.history()).toEqual(historyOfA);
			expect(await app.composerModel()).toBe(modelInA);
		},
		{ repos: ["shop-app"] },
	));
