import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";

const context = inject("e2e");

// A folder opened as a project shows its Super agent's row at once, while the
// page still waits for the server's lists before it selects the project. A
// person who opened that row meanwhile was taken back to a new chat, and what
// they wrote to the Super agent started a thread instead.

test("a person opens a new project's Super agent while the server is slow: they stay in it, and their message goes to it", () =>
	journey(
		context,
		"new-project-stay-in-chat",
		async (app) => {
			const slow = await app.delayRequestsWith("/_serverFn");
			const project = await app.addProjectFromFolder();
			const first = project.y2ChatId ?? "";
			await app.openSuperAgent(project.id);
			expect(await app.path(), "the row opens its chat").toContain(first);
			expect(slow.delayed(), "the server was slow").toBeGreaterThan(0);
			await slow.release();
			await delay(3000);
			expect(
				await app.path(),
				"still in it once the server answered",
			).toContain(first);
			await app.pickModel(0, "anthropic");
			await app.send("Hello there");
			await app.waitForReply(first, "Hello there");
			const landed = (await app.chats()).filter(
				(chat) => chat.title === "Hello there" && chat.id !== first,
			);
			expect(landed, "threads started by the message").toEqual([]);
			const { toasts, pageErrors } = await app.problems();
			expect([...toasts, ...pageErrors]).toEqual([]);
		},
		{ repos: ["shop-app"] },
	));

// The same late step, after a first message: the person started a chat in the
// new project and sent, the lists came in, and the page went to an empty new
// chat over the one that was answering (seen on CI in control-matrix).
test("a person sends a first message in a new project while the server is slow: the chat stays on screen with its answer", () =>
	journey(
		context,
		"new-project-first-message",
		async (app) => {
			const slow = await app.delayRequestsWith("/api/projects");
			await app.addProjectFromFolder();
			const { chatId } = await app.startChat("Write the release notes", {
				folder: "shop-app",
			});
			expect(slow.delayed(), "the project list was slow").toBeGreaterThan(0);
			await slow.release();
			await delay(3000);
			expect(
				await app.path(),
				"still in the chat once the server answered",
			).toContain(chatId);
			await app.waitForReply(chatId, "Write the release notes");
			const { toasts, pageErrors } = await app.problems();
			expect([...toasts, ...pageErrors]).toEqual([]);
		},
		{ repos: ["shop-app"] },
	));
