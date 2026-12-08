// The web reads and writes a local-only user's computer live through the relay
// (docs/design/local-only-chats.md, phase 3), with the real desktop app (hidden window,
// throwaway profile, ports and database) and a real browser page (headless Chrome, page
// screenshots only):
//
//   node --import tsx scripts/ademark/stack.ts --out <dir> --hub --local-only [--port 8861]
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/web-computers-proof.ts --out <dir> [--port 19510]
//
// Steps, each with its evidence in <out>/web-computers/report.json and shots/:
//   1. the app pairs itself and makes a chat on this computer (nothing for it on the server);
//   2. the browser (signed in, same user) lists the computer and its chat in "Computers";
//   3. opening it reads the chat live from the computer (first read approved by the app);
//   4. a message typed in the browser reaches the computer, runs there, and the reply shows;
//   5. the database holds NO row for that chat (no agent_session, no inbox row);
//   6. Stop from the browser ends a running turn on the computer;
//   7. the computer off: the browser shows it offline and none of its chats, and a send is refused;
//   8. reads turned off on the computer: the browser says so and lists nothing.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import { chromium } from "playwright-core";
import { Cdp, type Launched, launch, pageTarget } from "./lib";
import { startScriptedModel } from "./scripted-model";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "19510" },
		// "stop": a short diagnostic run that ends after step 6; "web": ends after the new-chat step (6d).
		until: { type: "string" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const port = Number(values.port);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	cookie: string;
	cookie2?: string;
	databaseUrl: string;
};
const work = join(out, "web-computers");
const home = join(work, "home");
const repo = join(work, "code", "web-proof-app");
const profile = join(work, "profile");
const shots = join(work, "shots");
const CHROME =
	process.env.ADEMARK_CHROME ??
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"], textarea[placeholder^="Message"], textarea')`;
const results: Record<string, unknown> = {};
const launched: Launched[] = [];
let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
const finish = (code: number) => {
	for (const app of launched) app.kill();
	void browser?.close().catch(() => undefined);
	writeFileSync(
		join(work, "report.json"),
		JSON.stringify(results, null, 2),
		"utf8",
	);
	console.log(JSON.stringify(results, null, 1));
	setTimeout(() => process.exit(code), 500).unref();
};
// The whole proof is bounded: past nine minutes it reports what it has and ends.
setTimeout(() => {
	console.error("[proof] overall timeout (9 minutes)");
	results.timedOut = true;
	finish(2);
}, 540_000).unref();
for (const event of ["uncaughtException", "unhandledRejection"] as const)
	process.on(event, (error) => {
		console.error(`[proof] ${event}:`, error);
		results.failure = String(error).slice(0, 300);
		finish(1);
	});

const gitEnv = {
	...process.env,
	HOME: home,
	GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
	GIT_AUTHOR_NAME: "Proof",
	GIT_AUTHOR_EMAIL: "proof@example.com",
	GIT_COMMITTER_NAME: "Proof",
	GIT_COMMITTER_EMAIL: "proof@example.com",
};
const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, env: gitEnv, encoding: "utf8" }).trim();
rmSync(work, { recursive: true, force: true });
for (const dir of [repo, home, shots]) mkdirSync(dir, { recursive: true });
writeFileSync(join(home, ".gitconfig"), "");
git(repo, "init", "--quiet", "-b", "main");
writeFileSync(join(repo, "README.md"), "# web proof app\n");
git(repo, "add", ".");
git(repo, "commit", "--quiet", "-m", "first");

let slowCalls = 0;
const model = await startScriptedModel({
	decide: ({ text }) => {
		const slow = /SLOW/.test(text) && slowCalls++ === 0;
		return slow
			? { tool: { name: "bash", input: { command: "sleep 120" } }, delayMs: 0 }
			: undefined;
	},
});

async function waitFor(c: Cdp, expression: string, timeoutMs = 30_000) {
	const end = Date.now() + timeoutMs;
	for (;;) {
		try {
			if (await c.eval<boolean>(`Boolean(${expression})`, false)) return true;
		} catch {
			// navigating
		}
		if (Date.now() > end) return false;
		await delay(60);
	}
}
async function press(
	c: Cdp,
	o: { key: string; code: string; vk: number; modifiers?: number },
) {
	for (const type of ["rawKeyDown", "keyUp"])
		await c.send("Input.dispatchKeyEvent", {
			type,
			key: o.key,
			code: o.code,
			windowsVirtualKeyCode: o.vk,
			modifiers: o.modifiers ?? 0,
		});
}
async function chooseLocal(c: Cdp) {
	await waitFor(c, `document.querySelector('[data-kind=where-it-runs]')`);
	await c.eval(
		`document.querySelector('[data-kind=where-it-runs] button').click()`,
		false,
	);
	await waitFor(
		c,
		`[...document.querySelectorAll('[role=option]')].some(e=>e.textContent.includes('This computer'))`,
	);
	await c.eval(
		`[...document.querySelectorAll('[role=option]')].find(e=>e.textContent.includes('This computer')).click()`,
		false,
	);
	await waitFor(c, `document.querySelector('#session-harness-select')`);
	await c.eval(
		`document.querySelector('#session-harness-select').click()`,
		false,
	);
	await waitFor(
		c,
		`document.querySelector('[data-local-source] [data-model-option]')`,
	);
	await c.eval(
		`document.querySelector('[data-local-source] [data-model-option]').click()`,
		false,
	);
	await waitFor(c, `document.querySelector('[data-kind=local-folder]')`);
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
}
async function sendText(c: Cdp, message: string) {
	const shown = `document.body.innerText.includes(${JSON.stringify(message)})`;
	for (let attempt = 0; attempt < 8; attempt++) {
		try {
			await waitFor(c, COMPOSER, 15_000);
			await c.eval(`${COMPOSER}?.focus()`, false);
			if ((await c.eval<string>(`${COMPOSER}?.value`, false)) !== message) {
				await c.eval(`${COMPOSER}?.select()`, false);
				await c.send("Input.insertText", { text: message });
				await delay(300);
				if ((await c.eval<string>(`${COMPOSER}?.value`, false)) !== message)
					continue;
			}
			await c.eval(`${COMPOSER}?.focus()`, false);
			await press(c, { key: "Enter", code: "Enter", vk: 13 });
			if (await waitFor(c, shown, 3000)) return true;
		} catch {
			await delay(500);
		}
	}
	return false;
}
async function attach() {
	const target = await pageTarget(port, 90_000, (u) =>
		u.startsWith(stack.origin),
	);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Network.enable");
	return c;
}
const start = (extraEnv: Record<string, string> = {}) => {
	const app = launch({
		profile,
		origin: stack.origin,
		port,
		home,
		modelUrl: model.url,
		extraEnv: {
			YTIMESY_LOCAL_FIRST: "*",
			YTIMESY_LOCAL_ONLY: "*",
			YTIMESY_DEV_AUTO_RECOVERY_FILE: join(work, "recovery.txt"),
			YTIMESY_DEV_AUTO_CONFIRM: "1",
			YTIMESY_DEV_HIDE_WINDOW: "1",
			...extraEnv,
		},
	});
	launched.push(app);
	return app;
};
async function shot(page: import("playwright-core").Page, name: string) {
	try {
		await page.screenshot({ path: join(shots, `${name}.png`) });
	} catch (error) {
		console.error(
			`[proof] shot ${name} skipped: ${String(error).slice(0, 80)}`,
		);
	}
}
const bodyText = (page: import("playwright-core").Page) =>
	page
		.evaluate(() => document.body.innerText.slice(0, 6000))
		// A navigation in flight: nothing readable yet.
		.catch(() => "");
async function until<T>(
	read: () => Promise<T>,
	ok: (value: T) => boolean,
	ms = 30_000,
) {
	const end = Date.now() + ms;
	let last = await read();
	while (!ok(last) && Date.now() < end) {
		await delay(500);
		last = await read();
	}
	return { ok: ok(last), last };
}

const db = new pg.Client({ connectionString: stack.databaseUrl });
await db.connect();

try {
	// ---- 1. pair the app, key, folder; then a chat made in the app's own window -------
	{
		const app = start();
		const c = await attach();
		await c.send("Network.setCookie", {
			name: "better-auth.session_token",
			value: stack.cookie,
			url: stack.origin,
			httpOnly: true,
			expires: Math.floor(Date.now() / 1000) + 86400,
		});
		await c.send("Page.navigate", { url: stack.origin });
		await waitFor(c, `document.body.innerText.includes('Continue')`, 60_000);
		await c
			.eval(
				`(() => { const b=[...document.querySelectorAll('button')].find(e=>e.textContent.trim()==='Continue'); if (b) b.click(); })()`,
				false,
			)
			.catch(() => undefined);
		for (let i = 0; ; i++) {
			const st = await c
				.eval<{ paired: boolean }>(`window.ytimesyDesktop.local.status()`)
				.catch(() => ({ paired: false }));
			if (st.paired) break;
			if (i > 120) throw new Error("the app never paired itself");
			await delay(500);
		}
		await c.eval(
			`window.ytimesyDesktop.local.setModelKey('anthropic','sk-ant-proof-key')`,
		);
		await delay(1500);
		await app.quit();
		const file = join(profile, "local-chats.json");
		const saved = JSON.parse(readFileSync(file, "utf8"));
		saved.folders = [repo];
		writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
	}
	let app = start();
	let c = await attach();
	await waitFor(c, COMPOSER, 60_000);
	await delay(2500);
	for (let i = 0; i < 120; i++) {
		const open = await c
			.eval<boolean>(
				`window.ytimesyDesktop.chats.list().then(r => r.available)`,
			)
			.catch(() => false);
		if (open) break;
		await delay(500);
	}
	await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
	await chooseLocal(c);
	const FIRST = "WEBPROOF first message on the computer";
	results.firstSent = await sendText(c, FIRST);
	await waitFor(c, `location.pathname.includes('/thread/')`, 20_000);
	const url = await c.eval<string>("location.href", false);
	const chatId = url.split("/thread/")[1]?.split(/[?#]/)[0] ?? "";
	results.chatId = chatId;
	results.firstAnswered = await waitFor(
		c,
		`document.body.innerText.includes('Echo:')`,
		40_000,
	);
	await delay(2000);
	// Nothing for this chat is on the server.
	const rowsFor = async (id: string) => ({
		agentSession: Number(
			(await db.query("select count(*) from agent_session where id=$1", [id]))
				.rows[0].count,
		),
		inbox: Number(
			(
				await db.query(
					"select count(*) from local_chat_inbox where chat_id=$1",
					[id],
				)
			).rows[0].count,
		),
		turns: Number(
			(
				await db.query("select count(*) from api_turn where session_id=$1", [
					id,
				])
			).rows[0].count,
		),
	});
	results.serverRowsAfterAppChat = await rowsFor(chatId);

	// ---- the browser: signed in as the same user -------------------------------------
	browser = await chromium.launch({ executablePath: CHROME, headless: true });
	const context = await browser.newContext({
		viewport: { width: 1440, height: 900 },
	});
	await context.addCookies([
		{
			name: "better-auth.session_token",
			value: stack.cookie,
			url: stack.origin,
			httpOnly: true,
		},
	]);
	const page = await context.newPage();
	const requests: string[] = [];
	page.on("request", (request) => {
		const u = new URL(request.url());
		if (
			u.origin === new URL(stack.origin).origin &&
			!u.pathname.includes("/assets/")
		)
			requests.push(`${request.method()} ${u.pathname}`);
	});
	// A fresh browser: the cookie banner away, the left sidebar open.
	const settle = async () => {
		await page
			.getByRole("button", { name: "Reject all" })
			.click({ timeout: 4000 })
			.catch(() => undefined);
		const open = page.getByRole("button", { name: "Open left sidebar" });
		if (await open.count())
			await open
				.first()
				.click()
				.catch(() => undefined);
	};
	await page.goto(stack.origin, { waitUntil: "domcontentloaded" });
	await delay(3000);
	await settle();

	// ---- 2. the browser lists the computer and its chat ------------------------------
	const listed = await until(
		() => bodyText(page),
		(text) =>
			text.includes("Computers") && text.includes("WEBPROOF first message"),
		60_000,
	);
	results.listedInBrowser = listed.ok;
	results.computersSection = (
		await page
			.locator(".sidebar-computers")
			.innerText()
			.catch(() => "")
	).slice(0, 400);
	await shot(page, "1-computers-section");
	// The server shows no folder name or path of the computer.
	const caps = await db.query("select capabilities from local_device");
	results.serverCapabilities = caps.rows.map((row) => row.capabilities);
	results.serverCapabilitiesHaveFolders = caps.rows.some(
		(row) => (row.capabilities?.folders?.length ?? 0) > 0,
	);
	results.serverCapabilitiesHavePath = JSON.stringify(caps.rows).includes(repo);

	// ---- 3. opening it reads the chat live ---------------------------------------------
	await page
		.locator(".sidebar-computers .sidebar-chat", { hasText: "WEBPROOF first" })
		.first()
		.click();
	const opened = await until(
		() => bodyText(page),
		(text) => text.includes("Echo:"),
		60_000,
	);
	results.openedLive = opened.ok;
	await shot(page, "2-opened-live");
	results.urlAfterOpen = page.url().replace(stack.origin, "");

	// ---- 4. a message typed in the browser reaches the computer -----------------------
	const WEB = "WEBPROOF typed in the browser";
	const composer = page
		.locator('textarea[placeholder^="Follow up"], textarea')
		.first();
	// The model of a chat the page opened from a computer's list: the computer's own models.
	results.modelPickerText = await page
		.locator("#session-harness-select")
		.first()
		.innerText()
		.catch(() => "");
	if (/Select model/i.test(String(results.modelPickerText))) {
		await page.locator("#session-harness-select").first().click();
		const option = page
			.locator("[data-local-source] [data-model-option]")
			.first();
		results.localModelOptionsShown = (await option.count()) > 0;
		if (results.localModelOptionsShown) await option.click();
		await page.keyboard.press("Escape");
	}
	await shot(page, "2b-model");
	await composer.click();
	await composer.fill(WEB);
	await composer.press("Enter");
	const echoed = await until(
		() => bodyText(page),
		(text) => text.includes(`Echo: ${WEB}`),
		60_000,
	);
	results.browserSendAnswered = echoed.ok;
	await shot(page, "3-browser-send");
	results.storeHoldsBrowserMessage = await waitFor(
		c,
		`window.ytimesyDesktop.chats.page({chatId: ${JSON.stringify(chatId)}}).then(p => p.local && p.items.some(i => String(i.text ?? '').includes(${JSON.stringify(WEB)})))`,
		20_000,
	).catch(() => false);

	// ---- 5. still no row on the server for that chat ----------------------------------
	results.serverRowsAfterBrowserSend = await rowsFor(chatId);

	// ---- 6. Stop from the browser -------------------------------------------------------
	const SLOW = "WEBPROOF SLOW command";
	await composer.click();
	await composer.fill(SLOW);
	await composer.press("Enter");
	await delay(5000);
	await shot(page, "4-before-stop");
	const stopButton = page.locator('button[aria-label="Stop"]').first();
	results.stopButtonShown = (await stopButton.count()) > 0;
	// The dev stack's "just updated" toast can sit over the button: click it in the page.
	if (results.stopButtonShown)
		await stopButton.evaluate((button) => (button as HTMLElement).click());
	const idle = await until(
		() =>
			c
				.eval<string>(
					`window.ytimesyDesktop.chats.list().then(l => (l.chats.find(x => x.id === ${JSON.stringify(chatId)}) || {}).state)`,
				)
				.catch(() => "?"),
		(state) => state === "idle" || state === "completed" || state === "stopped",
		30_000,
	);
	results.computerStateAfterStop = idle.last;
	results.stoppedOnComputer = idle.ok;
	await shot(page, "5-after-stop");
	results.serverRowsAfterStop = await rowsFor(chatId);
	// A short diagnostic run: steps 1 to 6 only.
	if (values.until === "stop") {
		await app.quit().catch(() => undefined);
		finish(0);
		await delay(5000);
	}

	// ---- 6b. two viewers: a second page of the same user sees what the first sends ------
	const deviceId = String(
		(await db.query("select id from local_device limit 1")).rows[0]?.id ?? "",
	);
	{
		const page2 = await context.newPage();
		await page2.goto(stack.origin, { waitUntil: "domcontentloaded" });
		await delay(3000);
		await page2
			.getByRole("button", { name: "Reject all" })
			.click({ timeout: 4000 })
			.catch(() => undefined);
		const openSidebar = page2.getByRole("button", {
			name: "Open left sidebar",
		});
		if (await openSidebar.count())
			await openSidebar
				.first()
				.click()
				.catch(() => undefined);
		await page2
			.locator(".sidebar-computers .sidebar-chat", {
				hasText: "WEBPROOF first",
			})
			.first()
			.click({ timeout: 60_000 });
		const first = await until(
			() => bodyText(page2),
			(text) => text.includes("Echo:"),
			60_000,
		);
		results.viewer2OpensChat = first.ok;
		const TWO = "WEBPROOF two viewers";
		const composer1 = page
			.locator('textarea[placeholder^="Follow up"], textarea')
			.first();
		await composer1.click();
		await composer1.fill(TWO);
		await composer1.press("Enter");
		results.viewer1Answered = (
			await until(
				() => bodyText(page),
				(text) => text.includes(`Echo: ${TWO}`),
				60_000,
			)
		).ok;
		// The second page reads the same chat again: it holds the same stream.
		await page2.reload({ waitUntil: "domcontentloaded" });
		await delay(2000);
		await page2
			.locator(".sidebar-computers .sidebar-chat", {
				hasText: "WEBPROOF first",
			})
			.first()
			.click({ timeout: 60_000 })
			.catch(() => undefined);
		results.viewer2SeesSameStream = (
			await until(
				() => bodyText(page2),
				(text) => text.includes(`Echo: ${TWO}`),
				60_000,
			)
		).ok;
		await shot(page2, "8-second-viewer");
		await page2.close();
	}

	// ---- 6c. another signed-in user cannot list or read this user's computer ------------
	if (stack.cookie2) {
		const other = await browser.newContext({
			viewport: { width: 1440, height: 900 },
		});
		await other.addCookies([
			{
				name: "better-auth.session_token",
				value: stack.cookie2,
				url: stack.origin,
				httpOnly: true,
			},
		]);
		const page3 = await other.newPage();
		await page3.goto(stack.origin, { waitUntil: "domcontentloaded" });
		await delay(4000);
		const askExpression = `(async () => {
			const post = async (url, body) => {
				const response = await fetch(url, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body),
				});
				return { status: response.status, body: (await response.text()).slice(0, 200) };
			};
			const device = ${JSON.stringify(deviceId)};
			const chat = ${JSON.stringify(chatId)};
			return {
				list: await post("/api/local-live/computer", { deviceId: device, op: "list", args: {} }),
				read: await post("/api/local-live/read", { sessionId: chat, deviceId: device, op: "page", args: {} }),
				send: await post("/api/local-live/computer", {
					deviceId: device,
					op: "send",
					chatId: chat,
					messageId: "message-other-1",
					payload: { v: 1, text: "intruder", modelId: "local:anthropic:claude-x" },
				}),
			};
		})()`;
		const asked = (await page3.evaluate(askExpression)) as Record<
			"list" | "read" | "send",
			{ status: number; body: string }
		>;
		results.otherUserAsked = asked;
		results.otherUserRefused = [asked.list, asked.read, asked.send].every(
			(a) => a.status >= 400,
		);
		const text = await bodyText(page3);
		results.otherUserSidebarShowsNothing =
			!text.includes("WEBPROOF") && !text.includes("Het.local");
		await shot(page3, "9-other-user");
		await other.close();
	} else results.otherUserSkipped = "stack was started without --second-user";

	// ---- 6d. a new chat started from the browser's composer on the computer -------------
	{
		const draftRowsBefore = Number(
			(await db.query("select count(*) from agent_session")).rows[0].count,
		);
		results.agentSessionRowsBeforeNewChat = draftRowsBefore;
		// With starts off the composer lists the computer as "Remote off" and does not take it.
		const offOptions = await page
			.locator("[role=option]")
			.allInnerTexts()
			.catch(() => []);
		results.composerWithStartsOffOptions = offOptions;
		await db.query("update local_device set remote_starts=true");
		await page.goto(stack.origin, { waitUntil: "domcontentloaded" });
		await delay(2500);
		await settle();
		await page
			.locator('button[aria-label="New chat"], button[title^="New chat"]')
			.first()
			.click({ timeout: 20_000 })
			.catch(() => undefined);
		// The new chat's own id lands first (the address names it): picking the computer
		// before that would be wiped by the id arriving.
		await page
			.waitForURL(/\/thread\//, { timeout: 30_000 })
			.catch(() => undefined);
		await delay(1500);
		await shot(page, "10-new-chat-composer");
		// Where it runs: the computer, and the folder its own list named.
		await page
			.locator("[data-kind=where-it-runs] button")
			.first()
			.click({ timeout: 20_000 })
			.catch(() => undefined);
		const placeOptions = await page
			.locator("[role=option]")
			.allInnerTexts()
			.catch(() => []);
		results.whereItRunsOptions = placeOptions;
		await page
			.locator("[role=option]", { hasText: /Het|This computer|computer/i })
			.first()
			.click({ timeout: 10_000 })
			.catch(() => undefined);
		await delay(1500);
		results.folderChipText = await page
			.locator("[data-kind=local-folder]")
			.first()
			.innerText()
			.catch(() => "");
		results.folderOffersPath = String(results.folderChipText).includes(repo);
		// A model of that computer.
		await page
			.locator("#session-harness-select")
			.first()
			.click({ timeout: 10_000 })
			.catch(() => undefined);
		const option = page
			.locator("[data-local-source] [data-model-option]")
			.first();
		results.newChatLocalModelShown = (await option.count()) > 0;
		if (results.newChatLocalModelShown)
			await option.click().catch(() => undefined);
		await page.keyboard.press("Escape");
		await shot(page, "11-new-chat-ready");
		const NEW = "WEBPROOF new chat from the browser";
		const composerNew = page
			.locator('textarea[placeholder^="What would you like"], textarea')
			.first();
		await composerNew.click();
		await composerNew.fill(NEW);
		// The owner turns starts off between picking the computer and sending.
		await db.query("update local_device set remote_starts=false");
		await composerNew.press("Enter");
		// Remote starts are off by default: the plain line says how to turn them on.
		const refused = await until(
			() => bodyText(page),
			(text) => /Settings/.test(text) && /other devices/.test(text),
			20_000,
		);
		results.startsOffLineShown = refused.ok;
		results.startsOffText =
			(await bodyText(page))
				.split("\n")
				.find((line) => /other devices/.test(line)) ?? "";
		await shot(page, "12-starts-off");
		// The owner turns them on at the computer (a direct write here: the setting is the account's).
		await db.query("update local_device set remote_starts=true");
		await composerNew.click();
		await composerNew.press("Enter");
		// The scripted model echoes the LAST user message, which for a chat in a folder with
		// repository instructions is that block, not the typed text: the answer is any Echo line
		// under the typed message, on the new chat (not the Super agent).
		const echoedNew = await until(
			() => bodyText(page),
			(text) => text.includes(NEW) && /Echo: /.test(text),
			40_000,
		);
		results.newChatAnswered = echoedNew.ok;
		results.stayedOnNewChat =
			!/I'm this project's Super agent/.test(String(echoedNew.last)) &&
			page.url().includes("/thread/");
		await delay(3000);
		const newUrl = page.url();
		const newChatId = newUrl.split("/thread/")[1]?.split(/[?#]/)[0] ?? "";
		// A reload on the chat's address opens that chat again (from its computer), not the Super agent.
		await page.reload({ waitUntil: "domcontentloaded" });
		const reopened = await until(
			() => bodyText(page),
			(text) => text.includes(NEW) && /Echo: /.test(text),
			40_000,
		);
		results.reloadReopensNewChat = reopened.ok;
		await shot(page, "13b-new-chat-after-reload");
		results.newChatId = newChatId;
		results.newChatOnComputer = newChatId
			? await c
					.eval<boolean>(
						`window.ytimesyDesktop.chats.list().then(l => l.chats.some(x => x.id === ${JSON.stringify(newChatId)}))`,
					)
					.catch(() => false)
			: false;
		results.serverRowsForNewChat = newChatId ? await rowsFor(newChatId) : null;
		await shot(page, "13-new-chat-answered");
		await delay(3000);
		results.agentSessionRowsAfterNewChat = Number(
			(await db.query("select count(*) from agent_session")).rows[0].count,
		);
		results.agentSessionRowsGrew =
			(results.agentSessionRowsAfterNewChat as number) > draftRowsBefore;
		results.newChatListedUnderComputer = (
			await until(
				async () =>
					await page
						.locator(".sidebar-computers")
						.innerText()
						.catch(() => ""),
				(text) => text.includes("WEBPROOF new chat"),
				40_000,
			)
		).ok;
	}
	if (values.until === "web") {
		await app.quit().catch(() => undefined);
		finish(0);
		await delay(5000);
	}

	// ---- 7. the computer off: offline, none of its chats, a send refused ----------------
	await app.quit();
	await delay(1500);
	const offline = await until(
		async () => {
			await page
				.reload({ waitUntil: "domcontentloaded" })
				.catch(() => undefined);
			await delay(1500);
			await settle();
			return page
				.locator(".sidebar-computers")
				.innerText()
				.catch(() => "");
		},
		(text) => text.includes("offline") && !text.includes("WEBPROOF"),
		150_000,
	);
	results.offlineShown = offline.ok;
	results.offlineSection = String(offline.last).slice(0, 300);
	await shot(page, "6-computer-off");
	const offlineSend = await page.evaluate(
		async ({ deviceId, chat }) => {
			const response = await fetch("/api/local-live/computer", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					deviceId,
					op: "send",
					chatId: chat,
					messageId: "message-offline-1",
					payload: { v: 1, text: "x", modelId: "local:anthropic:claude-x" },
				}),
			});
			return { status: response.status, body: await response.text() };
		},
		{
			deviceId: (await db.query("select id from local_device limit 1")).rows[0]
				?.id,
			chat: chatId,
		},
	);
	results.sendToOffComputer = offlineSend;
	results.inboxRowsWhileOff = Number(
		(await db.query("select count(*) from local_chat_inbox")).rows[0].count,
	);

	// ---- 8. reads turned off on the computer --------------------------------------------
	app = start({ YTIMESY_REMOTE_READS: "0" });
	c = await attach();
	await waitFor(c, COMPOSER, 60_000);
	const readsOff = await until(
		async () => {
			await page
				.reload({ waitUntil: "domcontentloaded" })
				.catch(() => undefined);
			await delay(1500);
			await settle();
			return page
				.locator(".sidebar-computers")
				.innerText()
				.catch(() => "");
		},
		(text) => text.includes("Reading is off") && !text.includes("WEBPROOF"),
		150_000,
	);
	results.readsOffShown = readsOff.ok;
	results.readsOffSection = String(readsOff.last).slice(0, 300);
	await shot(page, "7-reads-off");

	// ---- what the page asked of the server -------------------------------------------
	results.browserRequests = [...new Set(requests)].filter(
		(r) =>
			r.includes("local-live") ||
			r.includes("api/agent") ||
			r.includes("inbox"),
	);
	results.serverRowsAtEnd = await rowsFor(chatId);
	await app.quit().catch(() => undefined);
	finish(0);
} catch (error) {
	results.failure = String(error).slice(0, 400);
	finish(1);
}
