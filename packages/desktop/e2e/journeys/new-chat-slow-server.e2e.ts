import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";

const context = inject("e2e");

// Seen on CI (super-agent, super-agents-talk, queue-and-stop-here): "+" in
// the Threads list asks the server for a new empty chat in the open (cloud)
// project. When that answer came late, the person had already picked a folder
// on this computer and sent; the late answer then took over the screen with
// the empty cloud chat, and the chat the message went to closed.
test("a new chat sent to a folder on this computer stays open when the server's new empty chat answers late", () =>
	journey(
		context,
		"new-chat-slow-server",
		async (app) => {
			// The server's new-chat call (it names the chats to avoid) is slow.
			const slow = await app.delayRequestsWith("avoidSessionIds");
			const started = app.startChatInAddedFolder("Set up the linter");
			// The message is sent while the server's answer is still out.
			await delay(12_000);
			expect(slow.delayed(), "the server's new-chat call was delayed").toBe(1);
			await slow.release();
			const chat = await started;
			await delay(3000);
			expect(await app.path(), "the chat the message went to").toContain(
				chat.chatId,
			);
			await app.waitForReply(chat.chatId, "Set up the linter");
			const { toasts, pageErrors } = await app.problems();
			expect(toasts, "error toasts").toEqual([]);
			expect(pageErrors, "page errors").toEqual([]);
		},
		{ repos: ["shop-app"] },
	));
