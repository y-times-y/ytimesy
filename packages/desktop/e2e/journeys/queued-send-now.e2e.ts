import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import { WebPage } from "../web";

const context = inject("e2e");

// A person's report (desktop beta.9): a message waiting behind a running turn
// of a chat on this computer had only Remove; Send now and Edit, which a cloud
// chat has, were missing, in the app and in a browser showing that chat.

/** The app's window or a browser tab: both run a line of page code. */
type Page = { eval<T>(code: string, wait?: boolean): Promise<T> };
const SEND = `document.querySelector('button[aria-label="Send queued message"]')`;
const EDIT = `document.querySelector('button[aria-label="Edit queued message"]')`;
const WAITING = `/Queued in this chat|Sending now/.test(document.body.innerText)`;

async function until(what: string, check: () => Promise<boolean>, ms = 15_000) {
	const end = Date.now() + ms;
	while (!(await check())) {
		if (Date.now() > end) throw new Error(`Never saw: ${what}`);
		await delay(150);
	}
}
const sees = (page: Page, code: string) =>
	page.eval<boolean>(`Boolean(${code})`, false);

/** Rewrites the waiting message in place, as a person does. */
async function edit(page: Page, text: string) {
	await until("Edit", () => sees(page, EDIT));
	await page.eval(`${EDIT}.click()`, false);
	const BOX = `document.querySelector('textarea[aria-label="Edit queued message"]')`;
	await until("the edit box", () => sees(page, BOX));
	await page.eval(
		`(() => { const box = ${BOX}; const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(box, ${JSON.stringify(text)}); box.dispatchEvent(new Event('input', { bubbles: true })); })()`,
		false,
	);
	await delay(200);
	await page.eval(
		`[...document.querySelectorAll('.session-queued-action')].find((e) => e.textContent.trim() === 'Save').click()`,
		false,
	);
}

/** The model runs a 6 s command first; whatever it is asked next it echoes. */
function slowCommand(app: Desktop, ask: string, source: string) {
	app.model.script = (request) =>
		(request.lastUser.includes(ask) && request.toolsSince === 0
			? {
					tool: {
						name: source === "claude-code" ? "Bash" : "bash",
						input: { command: "sleep 6" },
					},
				}
			: undefined) as never;
}

for (const source of ["anthropic", "claude-code"] as const) {
	const route = source === "anthropic" ? "a key" : "Claude Code";

	test(`a chat on this computer (${route}): Send now gives a waiting message to the running turn, and Edit rewrites one`, () =>
		journey(
			context,
			`queued-send-now-${source}`,
			async (app) => {
				await app.addProjectFromFolder();
				const { chatId } = await app.startChat("What is in this folder?", {
					source,
				});
				await app.waitForReply(chatId, "What is in this folder?");

				// (First: the scripted model holds no turn of a chat that ran a tool.)
				// Edit: what starts after the turn is the text as rewritten.
				const long = "A long turn to wait behind";
				const release = app.model.hold(long);
				await app.send(long);
				await app.waitForState(chatId, "running", 30_000);
				await app.send("The first wording");
				const rewritten = "The second wording";
				app.model.sent.add(rewritten);
				await edit(app.c, rewritten);
				await delay(1500);
				release();
				await app.waitForReply(chatId, rewritten, 45_000);
				expect(app.model.requestsFor("The first wording")).toEqual([]);
				await app.waitForState(chatId, "idle", 15_000);

				// Send now: the running turn reads it after its command.
				const ask = "Run the slow command";
				const now = "Use the short form please";
				slowCommand(app, ask, source);
				await app.send(ask);
				await app.waitForState(chatId, "running", 30_000);
				await app.send(now);
				await until("Send now", () => sees(app.c, SEND));
				await app.shot(`queued-send-now-${source}`);
				await app.c.eval(`${SEND}.click()`, false);
				await app.waitForReply(chatId, now, 45_000);
				await app.waitForState(chatId, "idle", 15_000);
				const read = app.model.requestsFor(now);
				expect(read, "read once").toHaveLength(1);
				// The same turn: it had read the command's result, and never answered the first message alone.
				expect(read[0]?.allUserText, "with the first message").toContain(ask);
				const text = await app.c.eval<string>("document.body.innerText", false);
				expect(text).not.toContain(`Echo: ${ask}`);
				expect(await sees(app.c, WAITING), "nothing left waiting").toBe(false);
				const { toasts, pageErrors } = await app.problems();
				expect(toasts).toEqual([]);
				expect(pageErrors).toEqual([]);
			},
			{ repos: ["queue-app"], claudeCode: source === "claude-code" },
		));
}

test("from the web, a message waiting in a chat on the computer can be sent now, edited and removed", () =>
	journey(
		context,
		"queued-send-now-web",
		async (app) => {
			let web: WebPage | null = null;
			try {
				await app.addProjectFromFolder();
				const title = "Write the release notes";
				const { chatId } = await app.startChat(title, {
					source: "claude-code",
				});
				await app.waitForReply(chatId, title);
				web = await WebPage.open(context);
				await web.openComputerChat(chatId, title);
				expect(await web.shows(`Echo: ${title}`), "the chat is open").toBe(
					true,
				);

				const ask = "Run the slow command";
				const now = "Use the short form please";
				slowCommand(app, ask, "claude-code");
				app.model.sent.add(ask).add(now);
				await web.send(ask);
				await app.waitForState(chatId, "running", 30_000);
				await web.send(now);
				const tab = web.page;
				const page: Page = { eval: (code) => tab.evaluate(code) as never };
				await until("Send now on the web", () => sees(page, SEND), 5_000);
				await web.shot("queued-web");
				await page.eval(`${SEND}.click()`, false);
				expect(await web.shows(`Echo: ${now}`), "the answer").toBe(true);
				expect(app.model.requestsFor(now)[0]?.allUserText).toContain(ask);

				const long = "A long turn to wait behind";
				app.model.sent.add(long);
				const release = app.model.hold(long);
				await web.send(long);
				await until("the long turn", async () =>
					Boolean(app.model.requestsFor(long).length),
				);
				await web.send("The first wording");
				const rewritten = "The second wording";
				app.model.sent.add(rewritten);
				await edit(page, rewritten);
				await until("the rewritten text", () =>
					sees(
						page,
						`document.body.innerText.includes(${JSON.stringify(rewritten)})`,
					),
				);
				// Remove reaches the computer too.
				await web.send("Never mind this one");
				await until("two waiting", () =>
					sees(
						page,
						`document.querySelectorAll('button[aria-label="Edit queued message"]').length === 2`,
					),
				);
				await page.eval(
					`[...document.querySelectorAll('button[aria-label="Remove queued message"]')].at(-1).click()`,
					false,
				);
				await until("one waiting", () =>
					sees(
						page,
						`document.querySelectorAll('button[aria-label="Remove queued message"]').length === 1`,
					),
				);
				await delay(1500);
				release();
				expect(await web.shows(`Echo: ${rewritten}`), "as edited").toBe(true);
				await delay(3000);
				expect(app.model.requestsFor("The first wording")).toEqual([]);
				expect(app.model.requestsFor("Never mind this one")).toEqual([]);
			} finally {
				await web?.close();
			}
		},
		{ repos: ["queue-app"], claudeCode: true },
	));
