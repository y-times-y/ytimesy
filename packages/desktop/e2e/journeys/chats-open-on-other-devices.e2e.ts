import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import {
	closeSettings,
	openSettings,
	openSettingsSection,
	until,
} from "../computer-project";
import { type Desktop, journey } from "../harness";
import { WebPage } from "../web";

const context = inject("e2e");

// The owner, 2026-12-31: the computer asked "Show your chats in Chrome?" before
// another device of the same person could see a chat, which nobody is there to
// answer on a computer used from afar. The person's own devices are let in with
// no question; one switch on the computer closes its chats to all of them.

const CLOSED = "This computer does not let other devices use its chats.";
const STOP = 'button.session-send[aria-label="Stop"]';
const SWITCH = "document.getElementById('remote-reads')";

/** Clicks the switch in Settings > This computer with the mouse, and waits until it stays there. */
async function letOthersIn(app: Desktop, on: boolean) {
	const at = await app.c.eval<{ x: number; y: number }>(
		`(() => { const e = ${SWITCH}; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
		false,
	);
	for (const type of ["mousePressed", "mouseReleased"])
		await app.c.send("Input.dispatchMouseEvent", {
			type,
			...at,
			button: "left",
			clickCount: 1,
		});
	await until(`the switch ${on ? "on" : "off"}`, () =>
		app.c.eval<boolean>(
			`${SWITCH}?.getAttribute('aria-checked') === '${on}' && !${SWITCH}.disabled`,
			false,
		),
	);
}

test("a computer's chats open in the person's browser with no question, which reads, sends and stops there, until the computer's switch is turned off", () =>
	journey(
		context,
		"chats-open-on-other-devices",
		async (app) => {
			let web: WebPage | null = null;
			try {
				await app.addProjectFromFolder();
				const first = "Remember HERON";
				const { chatId } = await app.startChat(first);
				await app.waitForReply(chatId, first);

				// Another device of the same person: it sees the chat.
				web = await WebPage.open(context);
				const opened = await web.openComputerChat(chatId, first).then(
					() => null,
					(cause: unknown) => cause,
				);
				// (first: an unanswered question is why a chat would not be there)
				expect(app.questions(), "questions asked on the computer").toEqual([]);
				if (opened) throw opened;
				expect(
					await web.shows(`Echo: ${first}`, 30_000),
					"the chat's text in the browser",
				).toBe(true);
				expect(app.questions(), "questions asked on the computer").toEqual([]);

				// It sends, and gets the reply.
				const second = "What did I ask you to remember?";
				app.model.sent.add(second);
				await web.send(second);
				expect(await web.shows(`Echo: ${second}`), "the reply").toBe(true);
				await app.waitForState(chatId, "idle");

				// It stops a turn that runs on the computer.
				const long = "A long turn to stop from afar";
				app.model.sent.add(long);
				const release = app.model.hold(long);
				await web.send(long);
				await app.waitForState(chatId, "running");
				// (a Stop that comes before the model was asked leaves nothing to count)
				await until(
					"the model is asked",
					async () => app.model.requestsFor(long).length > 0,
				);
				await web.page.locator(STOP).click({ timeout: 20_000 });
				await app.waitForState(chatId, "idle", 20_000);
				release();
				await web.page.locator(STOP).waitFor({ state: "hidden" });
				expect(app.model.requestsFor(long)).toHaveLength(1);
				expect(await web.shows(`Echo: ${long}`, 2000)).toBe(false);
				expect(app.questions(), "questions after a send and a stop").toEqual(
					[],
				);
				expect(await web.problems()).toMatchObject({
					toasts: [],
					pageErrors: [],
				});

				// The person closes this computer's chats while the browser follows a
				// turn there: it re-reads a running chat every moment, so the reply
				// would come if anything still let it through.
				const secret = "Only this computer may see this";
				app.model.sent.add(secret);
				const answer = app.model.hold(secret);
				await web.send(secret);
				await app.waitForState(chatId, "running");
				await web.page.locator(STOP).waitFor({ timeout: 20_000 });
				const page = app.c;
				await openSettings(page);
				await openSettingsSection(page, "This computer");
				await until("the switch on", () =>
					page.eval<boolean>(
						`${SWITCH}?.getAttribute('aria-checked') === 'true'`,
						false,
					),
				);
				await page.eval(`${SWITCH}.scrollIntoView({ block: 'center' })`, false);
				// (the panel's own fade, for the picture)
				await delay(500);
				await app.shot("settings-other-devices");
				await letOthersIn(app, false);
				await app.shot("settings-other-devices-off");

				await closeSettings(page);

				// The chat open in the browser ends by itself: the reply stays on the
				// computer, also for a person who comes back to the tab.
				answer();
				await app.waitForReply(chatId, secret);
				expect(
					await web.shows("Closed to your other devices", 30_000),
					"the browser's sidebar says the computer is closed",
				).toBe(true);
				await web.page.evaluate(() =>
					window.dispatchEvent(new Event("visibilitychange")),
				);
				expect(
					await web.shows(`Echo: ${secret}`, 8000),
					"the reply read after the switch",
				).toBe(false);
				await web.shot("web-chat-closed", process.env.E2E_SHOTS);

				// A send from there is refused with one sentence, and never runs.
				const refused = "Nobody should run this";
				await web.send(refused);
				await until("the refusal in the browser", async () =>
					(await web?.toasts())?.some((toast) => toast.text.includes(CLOSED)),
				);
				await web.shot("web-send-refused", process.env.E2E_SHOTS);
				await delay(3000);
				expect(app.model.requestsFor(refused), "the refused one").toEqual([]);
				expect(
					await page.eval<string>("document.body.innerText", false),
				).not.toContain(refused);

				// Open again: the same page sends again and gets what it missed.
				await openSettings(page);
				await openSettingsSection(page, "This computer");
				await until("the switch", () =>
					page.eval<boolean>(`Boolean(${SWITCH})`, false),
				);
				await letOthersIn(app, true);
				await closeSettings(page);
				const last = "Good to be back";
				app.model.sent.add(last);
				await web.send(last);
				expect(await web.shows(`Echo: ${last}`), "the reply").toBe(true);
				expect(await web.shows(`Echo: ${secret}`), "what it missed").toBe(true);
				expect(app.model.requestsFor(refused), "the refused one").toEqual([]);
				expect(app.questions(), "questions in the whole journey").toEqual([]);
				expect(web.pageErrors).toEqual([]);
			} catch (error) {
				await web?.keepEvidence("chats-open-on-other-devices");
				throw error;
			} finally {
				await web?.close();
			}
		},
		{ repos: ["heron-app"], countQuestions: true },
	));
