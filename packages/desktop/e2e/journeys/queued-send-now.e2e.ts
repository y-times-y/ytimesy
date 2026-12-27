import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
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

/**
 * The model runs a 6 s command first; whatever it is asked next it echoes.
 * Resolves `running` once the command itself has started: a message sent now
 * before that is read before the command, not after it. (The stand-in Claude
 * Code only knows `sleep`: its command starts as the model asks for it.)
 */
function slowCommand(app: Desktop, ask: string, source: string) {
	const claude = source === "claude-code";
	const mark = join(app.dir, "slow-command-started");
	let asked = 0;
	app.model.script = (request) => {
		if (!request.lastUser.includes(ask) || request.toolsSince !== 0)
			return undefined as never;
		asked++;
		return {
			tool: claude
				? { name: "Bash", input: { command: "sleep 6" } }
				: {
						name: "bash",
						input: { command: `echo run >> '${mark}'; sleep 6` },
					},
		} as never;
	};
	const runs = () =>
		claude
			? asked
			: existsSync(mark)
				? readFileSync(mark, "utf8").trim().split("\n").length
				: 0;
	return {
		runs,
		running: () => until("the command running", async () => runs() > 0),
	};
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
				const command = slowCommand(app, ask, source);
				await app.send(ask);
				await app.waitForState(chatId, "running", 30_000);
				await app.send(now);
				await until("Send now", () => sees(app.c, SEND));
				await command.running();
				await app.shot(`queued-send-now-${source}`);
				await app.c.eval(`${SEND}.click()`, false);
				await app.waitForReply(chatId, now, 45_000);
				await app.waitForState(chatId, "idle", 15_000);
				const read = app.model.requestsFor(now);
				expect(read, "read once").toHaveLength(1);
				expect(command.runs(), "the command ran once").toBe(1);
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

// GitHub's Mac, 2026-12-22: Send now came before the first model call was
// answered. That call is dropped, and the next one has both messages: it runs
// the command and then answers, so two calls carry the message, in one turn.
test("a chat on this computer (a key): Send now before the model has answered at all gives the running turn both messages, and the work is done once", () =>
	journey(
		context,
		"queued-send-now-early",
		async (app) => {
			await app.addProjectFromFolder();
			const { chatId } = await app.startChat("What is in this folder?", {
				source: "anthropic",
			});
			await app.waitForReply(chatId, "What is in this folder?");
			const ask = "Run the slow command";
			const now = "Use the short form please";
			const command = slowCommand(app, ask, "anthropic");
			const answer = app.model.script;
			// The first call is still open when Send is pressed.
			let open: () => void = () => undefined;
			const held = new Promise<void>((done) => {
				open = done;
			});
			app.model.script = (request) =>
				request.lastUser.includes(ask) && !request.allUserText.includes(now)
					? { text: "Too early", until: held }
					: request.allUserText.includes(now) &&
							request.toolsSince === 0 &&
							command.runs() === 0
						? answer?.({ ...request, lastUser: ask })
						: undefined;
			try {
				await app.send(ask);
				await until("the first call", async () =>
					Boolean(app.model.requestsFor(ask).length),
				);
				await app.send(now);
				await until("Send now", () => sees(app.c, SEND));
				await app.c.eval(`${SEND}.click()`, false);
				await app.waitForReply(chatId, now, 45_000);
				await app.waitForState(chatId, "idle", 15_000);
				expect(
					app.model.requestsFor(now).map((request) => request.toolsSince),
					"one call that runs the command, one that answers",
				).toEqual([0, 1]);
				for (const request of app.model.requestsFor(now))
					expect(request.allUserText, "with the first message").toContain(ask);
				expect(command.runs(), "the command ran once").toBe(1);
				const text = await app.c.eval<string>("document.body.innerText", false);
				expect(text.split(`Echo: ${now}`), "one answer").toHaveLength(2);
				expect(text).not.toContain("Too early");
				expect(await sees(app.c, WAITING), "nothing left waiting").toBe(false);
				const { toasts, pageErrors } = await app.problems();
				expect(toasts).toEqual([]);
				expect(pageErrors).toEqual([]);
			} finally {
				open();
			}
		},
		{ repos: ["queue-app"] },
	));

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
				const command = slowCommand(app, ask, "claude-code");
				app.model.sent.add(ask).add(now);
				await web.send(ask);
				await app.waitForState(chatId, "running", 30_000);
				await web.send(now);
				const tab = web.page;
				const page: Page = { eval: (code) => tab.evaluate(code) as never };
				await until("Send now on the web", () => sees(page, SEND), 5_000);
				await command.running();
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

// The web page showed "Working on it…" for good, with a message the person had
// removed back in the queue, while the computer had answered everything: a read
// from before the Remove landed after it (2026-12-24, 3 of 120 runs). Here that
// read is held back every time.
test("from the web, a removed waiting message stays gone when an older read lands after it, and the next answers show", () =>
	journey(
		context,
		"queued-removed-late-read",
		async (app) => {
			let web: WebPage | null = null;
			let letGo = () => {};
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
				const tab = web.page;
				const page: Page = { eval: (code) => tab.evaluate(code) as never };

				const long = "A long turn to wait behind";
				const next = "The one to keep";
				const unwanted = "Never mind this one";
				app.model.sent.add(long).add(next);
				const release = app.model.hold(long);
				await web.send(long);
				await until("the long turn", async () =>
					Boolean(app.model.requestsFor(long).length),
				);
				await web.send(next);
				await web.send(unwanted);
				await until("two waiting", () =>
					sees(
						page,
						`document.querySelectorAll('button[aria-label="Edit queued message"]').length === 2`,
					),
				);

				// One read that still lists the unwanted message is held back.
				const gate = new Promise<void>((resolve) => {
					letGo = resolve;
				});
				let held = 0;
				let landed = false;
				await tab.route("**/api/local-live/read", async (route) => {
					const response = await route.fetch();
					const stale = !held && (await response.text()).includes(unwanted);
					if (stale) {
						held++;
						await gate;
					}
					await route.fulfill({ response });
					if (stale) landed = true;
				});
				await until("a read from before the Remove", async () => held === 1);
				const removed = tab.waitForResponse(
					(response) =>
						response.url().endsWith("/api/local-live/computer") &&
						Boolean(response.request().postData()?.includes('"remove"')),
				);
				await page.eval(
					`[...document.querySelectorAll('button[aria-label="Remove queued message"]')].at(-1).click()`,
					false,
				);
				await (await removed).finished();
				letGo();
				await until("the held read landed", async () => landed);
				// The rest of the reads go as they are (one under way when the page closes is no error).
				await tab.unrouteAll({ behavior: "ignoreErrors" });
				await delay(1000);
				expect(
					await sees(
						page,
						`document.body.innerText.includes(${JSON.stringify(unwanted)})`,
					),
					"the removed message is back",
				).toBe(false);

				release();
				expect(await web.shows(`Echo: ${next}`), "the next answer").toBe(true);
				expect(app.model.requestsFor(unwanted)).toEqual([]);
			} catch (error) {
				// The picture kept for a failed journey is the app's window.
				await web?.keepEvidence("queued-removed-late-read");
				throw error;
			} finally {
				letGo();
				await web?.page.unrouteAll({ behavior: "ignoreErrors" });
				await web?.close();
			}
		},
		{ repos: ["queue-app"], claudeCode: true },
	));

// GitHub's Mac, 2026-12-26 (the beta.13 release run): a read of the chat from
// before the press put the pressed message's Send back. The next press went to
// that button, and the message sent after it stayed waiting.
test("a chat on this computer, slow to take a press: a message sent now keeps saying so, and the next one's Send is its own", () =>
	journey(
		context,
		"queued-send-now-slow-press",
		async (app) => {
			await app.addProjectFromFolder();
			const { chatId } = await app.startChat("What is in this folder?");
			await app.waitForReply(chatId, "What is in this folder?");
			const long = "A long turn to wait behind";
			const release = app.model.hold(long);
			await app.send(long);
			await app.waitForState(chatId, "running", 30_000);

			const [first, second] = ["Say PELICAN", "Then stop after this one"];
			for (const text of [first, second]) app.model.sent.add(text);
			const row = (text: string) =>
				`[...document.querySelectorAll('[data-queued="true"]')].find((e) => e.textContent.includes(${JSON.stringify(text)}))`;
			const send = (text: string) =>
				`${row(text)}?.querySelector('button[aria-label="Send queued message"]')`;
			await app.send(first);
			await until("the first one's Send", () => sees(app.c, send(first)));
			const taken = app.holdPresses();
			await app.c.eval(`${send(first)}.click()`, false);
			await app.send(second);
			await until("the second one's Send", () => sees(app.c, send(second)));
			for (const end = Date.now() + 4_000; Date.now() < end; await delay(50))
				expect(
					await app.c.eval<string>(
						`${row(first)}?.querySelector('.session-queued-note')?.innerText ?? ''`,
						false,
					),
					"the pressed message",
				).toContain("Sending now");
			await app.shot("queued-send-now-slow-press");

			await app.c.eval(`${send(second)}.click()`, false);
			taken();
			await until(
				"the model reading both",
				async () =>
					app.model.requests.some(
						(asked) =>
							asked.allUserText.includes(first) &&
							asked.allUserText.includes(second),
					),
				30_000,
			);
			release();
			await app.waitForState(chatId, "idle", 30_000);
			expect(await sees(app.c, WAITING), "nothing left waiting").toBe(false);
			const { toasts, pageErrors } = await app.problems();
			expect(toasts).toEqual([]);
			expect(pageErrors).toEqual([]);
		},
		{ repos: ["queue-app"], slowApp: true },
	));
