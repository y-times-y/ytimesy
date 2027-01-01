import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";

const context = inject("e2e");

// The computer took a message, then the app could not read the chat: the page
// said "Nothing was sent" and put the text back in the box, and the next Enter
// ran it a second time. (The web's: web-parity.)

const BOX = `document.querySelector('textarea')`;
const FIRST = "Write the release notes";
const NEXT = "Add a changelog";
const TWICE = "Check the links";

const box = (app: Desktop) => app.c.eval<string>(`${BOX}.value`, false);
const said = async (app: Desktop) =>
	(await app.history())
		.filter((message) => message.role === "user")
		.map((message) => message.text);
const runs = (app: Desktop, text: string) => app.model.requestsFor(text).length;

async function until(what: string, holds: () => Promise<boolean> | boolean) {
	const end = Date.now() + 30_000;
	while (!(await holds())) {
		if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
		await delay(200);
	}
}

/** Past the 30 s after which an unanswered send is called not started: still shown as sent. */
async function staysSent(app: Desktop, texts: string[]) {
	const last = texts.at(-1) as string;
	await until("the message to run", () => runs(app, last) > 0);
	await delay(33_000);
	expect(await box(app), "not put back in the box").toBe("");
	expect(await said(app)).toEqual(texts);
	expect((await app.problems()).toasts).toEqual([]);
}

test("a message the computer took stays sent when the chat cannot be read after it, and runs once", () =>
	journey(
		context,
		"accepted-unread",
		async (app) => {
			const { chatId } = await app.startChatInAddedFolder(FIRST);
			await app.waitForReply(chatId, FIRST);
			app.model.sent.add(NEXT);
			await app.c.eval(`${BOX}.focus()`, false);
			await app.c.send("Input.insertText", { text: NEXT });
			await delay(300);
			const readsWork = app.failAppReads();
			for (const type of ["rawKeyDown", "keyUp"])
				await app.c.send("Input.dispatchKeyEvent", {
					type,
					key: "Enter",
					code: "Enter",
					windowsVirtualKeyCode: 13,
				});
			await staysSent(app, [FIRST, NEXT]);
			readsWork();
			await app.waitForReply(chatId, NEXT);
			expect(await said(app), "shown once").toEqual([FIRST, NEXT]);
			expect(runs(app, NEXT)).toBe(1);

			// The same message handed to the computer again: while it runs and after.
			app.model.sent.add(TWICE);
			const again = () =>
				app.c.eval(
					`window.ytimesyDesktop.chats.send(${JSON.stringify({
						chatId,
						text: TWICE,
						modelId: "local/anthropic/claude-opus-5-6",
						clientTurnId: crypto.randomUUID(),
						messageId: "77777777-7777-4777-8777-777777777777",
					})})`,
				);
			expect(await again()).toMatchObject({ started: true });
			expect(await again()).toMatchObject({ started: true });
			await app.waitForReply(chatId, TWICE);
			await delay(2000);
			expect(await again()).toMatchObject({ started: true });
			await delay(4000);
			expect(runs(app, TWICE)).toBe(1);
			expect(await said(app)).toEqual([FIRST, NEXT, TWICE]);
		},
		{ repos: ["shop-app"], slowApp: true },
	));

test("a new chat's first message stays sent when the chat cannot be read after it", () =>
	journey(
		context,
		"accepted-unread-new",
		async (app) => {
			let readsWork = () => {};
			await app.startChatInAddedFolder(FIRST, {
				noWait: true,
				picked: async () => {
					readsWork = app.failAppReads();
				},
			});
			await staysSent(app, [FIRST]);
			const chatId = await app.c.eval<string>(
				"location.pathname.split('/thread/')[1] ?? ''",
				false,
			);
			expect(chatId, "the chat is open").not.toBe("");
			readsWork();
			await app.waitForReply(chatId, FIRST);
			expect(await said(app)).toEqual([FIRST]);
			expect(runs(app, FIRST)).toBe(1);
		},
		{ repos: ["shop-app"], slowApp: true },
	));

// 2027-01-01: a project made by New project has no chat on the server, so the
// chat's id is made with the send; it was lost, and the page stayed on
// "Working on it…" for good.
test("a new project's first thread opens when it cannot be read after its first message", () =>
	journey(
		context,
		"accepted-unread-new-project",
		async (app) => {
			let readsWork = () => {};
			await app.addProjectFromFolder();
			await app.startChatInAddedFolder(FIRST, {
				noWait: true,
				picked: async () => {
					readsWork = app.failAppReads();
				},
			});
			await staysSent(app, [FIRST]);
			const chatId = await app.c.eval<string>(
				"location.pathname.split('/thread/')[1] ?? ''",
				false,
			);
			expect(chatId, "the chat is open").not.toBe("");
			readsWork();
			await app.waitForReply(chatId, FIRST);
			expect(await said(app)).toEqual([FIRST]);
			expect(runs(app, FIRST)).toBe(1);
		},
		{ repos: ["shop-app"], slowApp: true },
	));
