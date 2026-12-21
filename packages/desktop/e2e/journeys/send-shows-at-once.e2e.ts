import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import { type SendTiming, WebPage } from "../web";

const context = inject("e2e");

// The owner's report of 2026-12-14: in the desktop app, in a chat on this
// computer, Enter showed the chat as running at once, but the person's own
// message appeared only later, and the working line later still. Every send
// in a chat on the computer, in the app and in a browser, and a new chat's
// first message in the app,
// shows the message within 200 ms of Enter and the working line within 300 ms,
// both painted as soon as they are on the page, and shows the message once.

const BUBBLE_MS = 200;
const WORKING_MS = 300;
/** At most one frame. */
const UNSEEN_MS = 20;

function expectShownAtOnce(timing: SendTiming | null, where: string) {
	console.log(`[e2e] ${where}: ${JSON.stringify(timing)}`);
	const seen = JSON.stringify(timing);
	// The budgets hold on an idle machine. A shared runner that was late to run a
	// 10 ms timer before Enter (idleLateMs), or whose worker thread was held
	// from running while the message was awaited (stallMs), gets that much
	// more. The worker is not held by the page, so a page slow by its own work
	// or by waiting on a round trip gets nothing.
	const slack = Math.max(timing?.idleLateMs ?? 0, timing?.stallMs ?? 0);
	expect(timing?.bubbleMs, `${where}: the message shows (${seen})`).not.toBe(
		null,
	);
	expect(
		timing?.bubbleMs ?? Number.POSITIVE_INFINITY,
		`${where}: the message shows within ${BUBBLE_MS} ms of Enter (${seen})`,
	).toBeLessThanOrEqual(BUBBLE_MS + slack);
	expect(
		timing?.workingMs ?? Number.POSITIVE_INFINITY,
		`${where}: the working line shows within ${WORKING_MS} ms of Enter (${seen})`,
	).toBeLessThanOrEqual(WORKING_MS + slack);
	// Seen the moment it is in the transcript: not held unpainted for frames
	// (a slow or busy computer makes each frame long).
	expect(
		timing?.unseenMs ?? Number.POSITIVE_INFINITY,
		`${where}: the message is seen as soon as it is in the transcript (${seen})`,
	).toBeLessThanOrEqual(UNSEEN_MS);
}

function expectShownOnce(timing: SendTiming | null, where: string) {
	const seen = JSON.stringify(timing);
	expect(timing?.bubbles, `${where}: the message shows once (${seen})`).toBe(1);
	expect(
		timing?.maxBubbles,
		`${where}: the message never showed twice (${seen})`,
	).toBe(1);
}

/** A project on the computer with one finished chat in it. */
async function chatOnComputer(app: Desktop) {
	await app.addProjectFromFolder();
	const chat = await app.startChat("What does this project do?", {
		folder: "shop-app",
	});
	await app.waitForReply(chat.chatId, "What does this project do?");
	return chat.chatId;
}

/** The app and a browser tab of the same person; the tab is kept as evidence on a failure and must end with nothing wrong. */
function withWeb(
	name: string,
	body: (app: Desktop, web: WebPage) => Promise<void>,
) {
	return journey(
		context,
		name,
		async (app) => {
			const web = await WebPage.open(context);
			try {
				await body(app, web);
				expect(await web.problems(), "nothing went wrong on the page").toEqual({
					toasts: [],
					pageErrors: [],
					models: [],
					places: [],
				});
			} catch (error) {
				await web.keepEvidence(name);
				throw error;
			} finally {
				await web.close();
			}
		},
		{ repos: ["shop-app"] },
	);
}

test("in the app, a message sent in a chat on this computer shows at once with the working line, its reply streams, and it shows once", () =>
	journey(
		context,
		"send-at-once-app-computer",
		async (app) => {
			const chatId = await chatOnComputer(app);
			const text = "Add a changelog for the release";
			const release = app.model.hold(text);
			const timing = await app.timedSend(text);
			expectShownAtOnce(timing, "app, chat on this computer");
			await app.waitForState(chatId, "running", 30_000);
			release();
			await app.waitForReply(chatId, text);
			// The store's copy has replaced what the page showed at Enter.
			await delay(1500);
			expectShownOnce(await app.sendTiming(), "app, chat on this computer");
			const users = (await app.history()).filter((m) => m.role === "user");
			expect(users.filter((m) => m.text.includes(text))).toHaveLength(1);
		},
		{ repos: ["shop-app"] },
	));

test("in the app, the first message of a new chat on this computer shows at once with the working line, its reply streams, and it shows once", () =>
	journey(
		context,
		"send-at-once-app-new-chat",
		async (app) => {
			await app.addProjectFromFolder();
			const text = "Write the release notes";
			const release = app.model.hold(text);
			const chat = await app.startChat(text, {
				folder: "shop-app",
				timed: true,
			});
			expectShownAtOnce(chat.timing, "app, new chat on this computer");
			await app.waitForState(chat.chatId, "running", 30_000);
			release();
			await app.waitForReply(chat.chatId, text);
			await delay(1500);
			expectShownOnce(await app.sendTiming(), "app, new chat on this computer");
		},
		{ repos: ["shop-app"] },
	));

test("in a browser, a message sent in a chat on the computer shows at once with the working line, its reply streams, and it shows once", () =>
	withWeb("send-at-once-web-computer", async (app, web) => {
		const chatId = await chatOnComputer(app);
		await web.openComputerChat(chatId, "What does this project do?");
		expect(await web.shows("Echo: What does this project do?")).toBe(true);
		const text = "Add a changelog for the release";
		const release = app.model.hold(text);
		app.model.sent.add(text);
		const timing = await web.timedSend(text);
		expectShownAtOnce(timing, "browser, chat on the computer");
		await app.waitForState(chatId, "running", 30_000);
		release();
		expect(await web.shows(`Echo: ${text}`), "the reply").toBe(true);
		await app.waitForState(chatId, "idle", 30_000);
		await delay(1500);
		expectShownOnce(await web.sendTiming(), "browser, chat on the computer");
	}));
