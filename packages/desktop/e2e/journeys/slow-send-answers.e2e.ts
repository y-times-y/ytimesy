import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import {
	type Desktop,
	journey,
	pairBaseProfile,
	REFUSED_SEND,
} from "../harness";

const context = inject("e2e");

// What a person does while the answer to a send is still out (a busy computer,
// a slow server): the send's own request is held here. (A new chat's first
// message: new-chat-slow-server; a second message at once:
// queued-message-shows; the turn's end: turn-end-stays-ended.)

const BOX = `document.querySelector('textarea')`;
const STOP = `document.querySelector('button.session-send[aria-label="Stop"]')`;
const ASK = "What is in this folder?";
const FIRST = "Check the notes";
const SECOND = "Then list the open ones";

const box = (app: Desktop) => app.c.eval<string>(`${BOX}.value`, false);
const said = async (app: Desktop) =>
	(await app.history())
		.filter((message) => message.role === "user")
		.map((message) => message.text);

/** Types into the box and presses Enter once: no retry hides an Enter that did nothing. */
async function enter(app: Desktop, text: string) {
	app.model.sent.add(text);
	await app.c.eval(`${BOX}.focus()`, false);
	await app.c.send("Input.insertText", { text });
	await delay(250);
	for (const type of ["rawKeyDown", "keyUp"])
		await app.c.send("Input.dispatchKeyEvent", {
			type,
			key: "Enter",
			code: "Enter",
			windowsVirtualKeyCode: 13,
		});
	await delay(500);
}

async function until(what: string, holds: () => Promise<boolean>) {
	const end = Date.now() + 30_000;
	while (!(await holds())) {
		if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
		await delay(200);
	}
}

/** A chat whose sends go through the server, with one answered message. */
function slowChat(
	name: string,
	body: (app: Desktop, chatId: string) => Promise<void>,
	/** The server refuses the send: the person is told. */
	fails = false,
) {
	return async () => {
		const profile = join(context.root, `profile-${name}`);
		await pairBaseProfile(context, profile, context.cookie2);
		await journey(
			{ ...context, baseProfile: profile },
			name,
			async (app) => {
				const { chatId } = await app.startChatInAddedFolder(ASK, {
					source: "claude-code",
				});
				await app.waitForReply(chatId, ASK);
				await body(app, chatId);
				const { toasts, pageErrors } = await app.problems();
				expect(toasts, "error toasts").toEqual(fails ? [REFUSED_SEND] : []);
				expect(pageErrors, "page errors").toEqual([]);
			},
			{
				repos: ["notes-app"],
				claudeCode: true,
				expectedToasts: fails ? [/^Too many messages/] : [],
				slowApp: true,
				env: () => ({ YTIMESY_LOCAL_ONLY: "nobody" }),
			},
		);
	};
}

test(
	"a message sent mid-turn whose own answer is slow stays shown when the turn ends, and runs once",
	slowChat("slow-mid-turn", async (app, chatId) => {
		const finish = app.model.hold(FIRST);
		await app.send(FIRST);
		await app.waitForState(chatId, "running", 30_000);
		const slow = await app.delayRequestsWith(SECOND);
		await enter(app, SECOND);
		expect(await box(app), "the message left the box").toBe("");
		// Sends go out one at a time: it leaves once the first one's is answered.
		await until("the second send to go out", async () => slow.delayed() === 1);
		finish();
		await until("the first reply", async () =>
			(await app.history()).some((m) => m.text.includes(`Echo: ${FIRST}`)),
		);
		await delay(3000);
		expect(await said(app), "still shown").toEqual([
			ASK,
			FIRST,
			expect.stringContaining(SECOND),
		]);
		await slow.release();
		await app.waitForReply(chatId, SECOND);
		expect(await said(app), "each once").toEqual([ASK, FIRST, SECOND]);
	}),
);

/** `hold` holds the first send's answer; what it returns lets it go. */
async function stopWithOneWaiting(
	app: Desktop,
	chatId: string,
	hold: () => Promise<() => unknown>,
) {
	const finish = app.model.hold(FIRST);
	const answer = await hold();
	await enter(app, FIRST);
	await enter(app, SECOND);
	expect(await box(app)).toBe("");
	// The page reads the server and this computer's store again while neither
	// holds the message: the turn it waits for has not ended.
	await app.repeatComputerStatus();
	const reads = Date.now() + 8000;
	while (Date.now() < reads) {
		await app.c.eval(`window.dispatchEvent(new Event("focus"))`, false);
		expect(
			await app.c.eval<boolean>(`Boolean(${STOP})`, false),
			"Stop while the send is unanswered",
		).toBe(true);
		await delay(250);
	}
	await app.c.eval(`${STOP}.click()`, false);
	await until("the waiting text in the box", async () =>
		(await box(app)).includes(SECOND),
	);
	await answer();
	// The first message's turn may start after the Stop: it is stopped too.
	await delay(8000);
	const shown = await app.c.eval<boolean>(
		`Boolean(${STOP}?.getClientRects().length)`,
		false,
	);
	expect(shown, "Stop shown after the Stop").toBe(false);
	const state = (await app.chats()).find((c) => c.id === chatId)?.state;
	expect(state, "the chat's state").not.toBe("running");
	expect(app.model.requestsFor(SECOND), "the waiting one ran").toEqual([]);
	finish();
	// The chat goes on: the text in the box is sent and answered.
	await enter(app, "");
	await until("a reply after the Stop", async () =>
		(await app.history()).some(
			(m) => m.role === "assistant" && m.text.includes(SECOND),
		),
	);
}

test(
	"Stop while a send is unanswered and another waits: nothing runs on, and the waiting text is back in the box",
	slowChat("slow-stop", (app, chatId) =>
		stopWithOneWaiting(app, chatId, async () => {
			const slow = await app.delayRequestsWith(FIRST);
			return () => slow.release();
		}),
	),
);

test("the same Stop in a chat only this computer holds, the app slow to answer", () =>
	journey(
		context,
		"slow-stop-here",
		async (app) => {
			await app.addProjectFromFolder();
			const { chatId } = await app.startChat(ASK);
			await app.waitForReply(chatId, ASK);
			await stopWithOneWaiting(app, chatId, async () => app.holdAppSends());
			const { toasts, pageErrors } = await app.problems();
			expect(toasts, "error toasts").toEqual([]);
			expect(pageErrors, "page errors").toEqual([]);
		},
		{ repos: ["notes-app"], slowApp: true },
	));

test(
	"another chat opened while a send is unanswered stays as it is, and the message ran in its own chat",
	slowChat("slow-switch", async (app, chatId) => {
		const other = await app.startChatInAddedFolder("Name the main file", {
			source: "claude-code",
		});
		await app.waitForReply(other.chatId, "Name the main file");
		await app.openThread(chatId);
		const slow = await app.delayRequestsWith(FIRST);
		await enter(app, FIRST);
		await enter(app, SECOND);
		await app.openThread(other.chatId);
		await slow.release();
		await until("both ran", async () =>
			Boolean(app.model.requestsFor(SECOND).length),
		);
		await delay(3000);
		expect(await app.path()).toContain(other.chatId);
		expect(await said(app), "the other chat").toEqual(["Name the main file"]);
		await app.openThread(chatId);
		await app.waitForReply(chatId, SECOND);
		expect(await said(app), "each once, in order").toEqual([
			ASK,
			FIRST,
			SECOND,
		]);
	}),
);

// Found 2026-12-28 on a phone's connection: the text came back with "Sending
// did not finish", though nothing was wrong with it.
test(
	"a send whose connection drops goes again by itself, once and in order",
	slowChat("slow-dropped", async (app, chatId) => {
		const slow = await app.delayRequestsWith(FIRST);
		await enter(app, FIRST);
		await enter(app, SECOND);
		await slow.release("lost");
		await app.waitForReply(chatId, SECOND);
		expect(await box(app), "nothing came back to the box").toBe("");
		expect(await said(app), "each once, in order").toEqual([
			ASK,
			FIRST,
			SECOND,
		]);
		expect(app.model.requestsFor(FIRST).length, "FIRST ran once").toBe(1);
	}),
);

test(
	"a send the server refuses gives its text back, before what was typed since, and the next message still runs",
	slowChat(
		"slow-fails",
		async (app, chatId) => {
			const slow = await app.delayRequestsWith(FIRST);
			await enter(app, FIRST);
			await enter(app, SECOND);
			await app.c.send("Input.insertText", { text: "typed since" });
			await slow.release("refused");
			await until("the text back in the box", async () =>
				(await box(app)).includes(FIRST),
			);
			expect(await box(app)).toBe(`${FIRST}\n\ntyped since`);
			await app.waitForReply(chatId, SECOND);
			expect(await said(app), "only the one that was sent").toEqual([
				ASK,
				SECOND,
			]);
		},
		true,
	),
);

test(
	"a send the server refuses after another chat was opened waits in its own chat's box",
	slowChat(
		"slow-fails-elsewhere",
		async (app, chatId) => {
			const other = await app.startChatInAddedFolder("Name the main file", {
				source: "claude-code",
			});
			await app.waitForReply(other.chatId, "Name the main file");
			await app.openThread(chatId);
			const slow = await app.delayRequestsWith(FIRST);
			await enter(app, FIRST);
			await app.openThread(other.chatId);
			await slow.release("refused");
			await delay(4000);
			expect(await box(app), "the other chat's box").toBe("");
			await app.openThread(chatId);
			await until("the text in its own chat's box", async () =>
				(await box(app)).includes(FIRST),
			);
			expect(await said(app)).toEqual([ASK]);
		},
		true,
	),
);
