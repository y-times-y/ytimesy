import { existsSync, readFileSync, writeFileSync } from "node:fs";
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


/** Throwaway: everything the page's live connections and reads brought, with times. */
function record(web: WebPage) {
	const lines: string[] = [];
	const start = Date.now();
	const note = (line: string) => lines.push(`${Date.now() - start} ${line}`);
	const cut = (data: unknown) => String(data).slice(0, 1500);
	web.page.on("websocket", (socket) => {
		const name = new URL(socket.url()).pathname;
		note(`WS open ${socket.url()}`);
		socket.on("framereceived", (f) => note(`WS ${name} < ${cut(f.payload)}`));
		socket.on("framesent", (f) => note(`WS ${name} > ${cut(f.payload)}`));
		socket.on("close", () => note(`WS close ${name}`));
		socket.on("socketerror", (e) => note(`WS error ${name} ${e}`));
	});
	web.page.on("request", (r) => {
		if (/_serverFn|\/api\//.test(r.url()))
			note(`REQ ${r.method()} ${r.url().slice(0, 300)} ${cut(r.postData() ?? "").slice(0, 400)}`);
	});
	web.page.on("requestfailed", (r) => note(`REQ failed ${r.url().slice(0, 300)} ${r.failure()?.errorText}`));
	web.page.on("response", async (r) => {
		if (!/_serverFn|\/api\//.test(r.url())) return;
		const at = `RES ${r.status()} ${r.url().slice(0, 300)}`;
		note(at);
		const body = await r.text().catch(() => "");
		note(`BODY ${at} len=${body.length} hasEdited=${body.includes("Echo: The second wording")} ${body.slice(0, 500)}`);
	});
	web.page.on("console", (m) => note(`CONSOLE ${m.type()} ${m.text().slice(0, 300)}`));
	return { lines, note };
}
async function late(
	app: Desktop,
	web: WebPage,
	log: ReturnType<typeof record>,
	text: string,
	label: string,
) {
	log.note(`WAIT ${text}`);
	const from = Date.now();
	let appAt = -1;
	const watch = until(
		"the app's own answer",
		() => sees(app.c as never, `document.body.innerText.includes(${JSON.stringify(text)})`),
		60_000,
	).then(
		() => {
			appAt = Date.now() - from;
			log.note(`APP shows ${text}`);
		},
		() => log.note("APP never"),
	);
	const ok = await web.shows(text);
	const webAt = Date.now() - from;
	await watch;
	console.log(`[probe] ${label}: web ${ok ? webAt : "NEVER"} ms, app ${appAt} ms`);
	if (ok) return;
	await web.keepEvidence(`${label}-60s`);
	const more = await web.shows(text, 35_000);
	log.note(`35 s more: ${more}`);
	await web.keepEvidence(`${label}-95s`);
	await web.reload().catch((e) => log.note(`reload ${e}`));
	const reloaded = await web.shows(text, 15_000);
	log.note(`after a reload: ${reloaded}`);
	await web.keepEvidence(`${label}-reloaded`);
	const dir = process.env.E2E_ARTIFACTS;
	if (dir) writeFileSync(join(dir, `web-${label}-live.log`), log.lines.join("\n"));
	console.log(`[probe] ${label}: MISSED, 35 s more ${more}, after a reload ${reloaded}`);
	throw new Error(`${label}: the web page never showed it (35 s more: ${more}, reload: ${reloaded})`);
}

for (let round = 1; round <= Number(process.env.PROBE_ROUNDS ?? 30); round++)
	test(`web queue probe ${round}`, () =>
	journey(
		context,
		`queue-probe-${round}`,
		async (app) => {
			let web: WebPage | null = null;
			try {
				await app.addProjectFromFolder();
				const title = "Write the release notes";
				const { chatId } = await app.startChat(title, {
					source: "claude-code",
				});
				await app.waitForReply(chatId, title);
				let log = null as unknown as ReturnType<typeof record>;
				WebPage.onPage = (opened) => {
					log = record(opened);
				};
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
				await late(app, web, log, `Echo: ${now}`, `sent-now-${round}`);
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
				await late(app, web, log, `Echo: ${rewritten}`, `edited-${round}`);
				await delay(3000);
				expect(app.model.requestsFor("The first wording")).toEqual([]);
				expect(app.model.requestsFor("Never mind this one")).toEqual([]);
			} finally {
				await web?.close();
			}
		},
		{ repos: ["queue-app"], claudeCode: true },
	));
