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

// Seen on a Mac runner (working-thread): the answer landed after Enter, while
// the app was still making the folder's project. The message ran in a chat the
// page did not open; the page showed the empty cloud chat with "Sending…".
test("a new chat's message sent just before the server's new empty chat arrives runs in the chat on screen", () =>
	journey(
		context,
		"new-chat-answer-mid-send",
		async (app) => {
			const answer = await app.answerOnEnter("avoidSessionIds");
			const { chatId } = await app.startChatInAddedFolder("Set up the linter", {
				enter: answer.enter,
			});
			expect(await answer.landed(), "the answer landed with Enter").toBe(true);
			await app.waitForReply(chatId, "Set up the linter");
			expect(await app.path(), "the chat the message went to").toContain(
				chatId,
			);
			const { toasts, pageErrors } = await app.problems();
			expect(toasts, "error toasts").toEqual([]);
			expect(pageErrors, "page errors").toEqual([]);
		},
		{ repos: ["shop-app"] },
	));

// Seen on a Mac runner (mods-plugins): a new chat in a project of this
// computer is not on the server, whose answer to the page's read of it names
// no chat. Late, it took the chat away under the person: the composer started
// over, and the chat ran in the project's folder, not in the one picked.
test("a folder, a model and a text chosen in a new chat stay when the server's answer about it is late", () =>
	journey(
		context,
		"new-chat-late-read",
		async (app) => {
			const CHIP = `document.querySelector('[data-kind=local-folder] [aria-label="Project folder"]')`;
			const BOX = `document.querySelector('textarea')`;
			const chip = () =>
				app.c.eval<string>(`${CHIP}?.textContent ?? ""`, false);
			const until = async (what: string, holds: () => Promise<boolean>) => {
				const end = Date.now() + 20_000;
				while (!(await holds())) {
					if (Date.now() > end) throw new Error(`Timed out: ${what}`);
					await delay(100);
				}
			};
			// A second folder of this computer: the app's own mods folder.
			await app.c.eval(`window.ytimesyDesktop.mods.prepareCustomize()`);
			const project = await app.addProjectFromFolder();
			await until("the project's chat", async () =>
				(await chip()).includes("shop-app"),
			);
			const slow = await app.delayRequestsWith(project.id);
			await app.c.eval(
				`document.querySelector('.sidebar-section-add').click()`,
				false,
			);
			await until("the read of the new chat", async () => slow.delayed() > 0);
			await until("the new chat's folder", async () =>
				(await chip()).includes("shop-app"),
			);
			await app.c.eval(`${CHIP}.click()`, false);
			const option = `[...document.querySelectorAll('[role=option]')].find(e => e.textContent.trim() === 'mods')`;
			await until("the other folder", () =>
				app.c.eval<boolean>(`Boolean(${option})`, false),
			);
			await app.c.eval(`${option}.click()`, false);
			await until("the folder picked", async () =>
				(await chip()).includes("mods"),
			);
			const model = await app.pickModel(1);
			const text = "Name the main file";
			await app.typeInComposer(text);
			await slow.release();
			await delay(3000);
			expect(await chip(), "the folder picked").toContain("mods");
			expect(await app.composerModel(), "the model picked").toContain(model);
			expect(await app.c.eval(`${BOX}.value`, false), "the text").toBe(text);
			await app.send(text);
			await until("the chat", async () =>
				(await app.chats()).some((chat) => chat.title === text),
			);
			const made = (await app.chats()).find((chat) => chat.title === text);
			expect(made?.folder, "where the chat works").toMatch(/\/mods$/);
			await app.waitForReply(made?.id as string, text);
			const { toasts, pageErrors } = await app.problems();
			expect(toasts, "error toasts").toEqual([]);
			expect(pageErrors, "page errors").toEqual([]);
		},
		{ repos: ["shop-app"] },
	));
