// Remove and Send on a queued message of an imported chat, in the real desktop app (hidden window,
// throwaway profile, ports and database, a fixture HOME of fake coding sessions; never your real
// sessions):
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/queued-imported-proof.ts --out <dir> --shots <dir> \
//     [--action remove|send] [--local-only] [--port 19440]
//
// Needs stack.ts and `measure.ts --tests setup` in the same --out. An imported session is
// continued with the scripted model, a message is sent while a slow turn runs (it waits queued),
// then its Remove or Send is clicked: the pane, the composer, the console and every exception
// are recorded. Page screenshots only (CDP).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { createAgentFixtureHome } from "../../src/local-sessions/test-fixture-home";
import {
	claude21Records,
	claudeFile,
	setMtime,
	writeJsonl,
} from "../../src/local-sessions/test-fixtures";
import { Cdp, copyProfile, launch, pageTarget } from "./lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		shots: { type: "string" },
		port: { type: "string", default: "19440" },
		action: { type: "string", default: "remove" },
		// The route on this computer, matched against its source and name (e.g. codex); default the first one (the scripted model).
		route: { type: "string" },
		// A slow network: the server's answer to the click is held until the chat's turns have ended
		// (the state a failed turn leaves: a waiting message under a chat that is not running).
		hold: { type: "boolean", default: false },
		// The app in local-only mode (the stack then runs with --local-only): the chat has no server record.
		"local-only": { type: "boolean", default: false },
	},
});
if (!values.out || !values.shots)
	throw new Error("--out and --shots are required");
const out = resolve(values.out);
const shots = resolve(values.shots);
mkdirSync(shots, { recursive: true });
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	modelUrl: string;
};
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"]')`;
const ANSWER = "Hello there, friend.";
const report: Record<string, unknown> = {};
let recording = false;
let holding = false;
let held: string | null = null;
const setDelay = (ms: number) =>
	writeFileSync(join(out, "model-delay-ms"), String(ms));
setDelay(0);

// ---- the fixture: sessions in two folders this computer has NOT allowed
const fixture = createAgentFixtureHome();
const base = join(fixture.home, "..");
const FOLDERS = { "shop-app": 4, "notes-app": 3 } as const;
let n = 0;
for (const [name, count] of Object.entries(FOLDERS)) {
	const cwd = join(base, "code", name);
	mkdirSync(cwd, { recursive: true });
	for (let i = 0; i < count; i++) {
		const title = `${name} task ${i + 1}`;
		const records = JSON.parse(
			JSON.stringify(claude21Records(cwd))
				.replaceAll("fix the parser please", title)
				.replaceAll("Parser fix", title),
		) as { sessionId?: string }[];
		const id = `queued-${n}`;
		for (const record of records) if (record.sessionId) record.sessionId = id;
		const file = claudeFile(fixture.home, cwd, id);
		writeJsonl(file, records);
		setMtime(file, Date.now() - (n + 1) * 3 * 3_600_000);
		n++;
	}
}
const TOTAL = n;

const profile = join(out, "profile-queued-imported-proof");
copyProfile(join(out, "profile-base"), profile);
const file = join(profile, "local-chats.json");
const saved = JSON.parse(readFileSync(file, "utf8"));
saved.folders = [fixture.repo];
writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });

async function waitFor(c: Cdp, expression: string, timeoutMs = 30_000) {
	const end = Date.now() + timeoutMs;
	for (;;) {
		try {
			if (await c.eval<boolean>(`Boolean(${expression})`, false)) return true;
		} catch {
			// navigating
		}
		if (Date.now() > end) return false;
		await delay(80);
	}
}
async function snap(c: Cdp, name: string) {
	await c.send("Emulation.setDeviceMetricsOverride", {
		width: 1280,
		height: 900,
		deviceScaleFactor: 1,
		mobile: false,
	});
	await delay(300);
	const { data } = await c.send("Page.captureScreenshot", { format: "png" });
	writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
}
async function click(c: Cdp, selector: string) {
	const box = await c.eval<{ x: number; y: number } | null>(
		`(() => { const e = ${selector}; if (!e) return null; e.scrollIntoView({block:'center'}); const r = e.getBoundingClientRect(); return { x: r.x + Math.min(r.width / 2, 120), y: r.y + r.height / 2 }; })()`,
		false,
	);
	if (!box) return false;
	for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
		await c.send("Input.dispatchMouseEvent", {
			type,
			x: box.x,
			y: box.y,
			button: "left",
			clickCount: 1,
		});
	await delay(500);
	return true;
}
const press = async (
	c: Cdp,
	o: { key: string; code: string; vk: number; modifiers?: number },
) => {
	for (const type of ["rawKeyDown", "keyUp"])
		await c.send("Input.dispatchKeyEvent", {
			type,
			key: o.key,
			code: o.code,
			windowsVirtualKeyCode: o.vk,
			modifiers: o.modifiers ?? 0,
		});
};
const THREADS = `document.querySelector('.sidebar-threads-section')`;
const ROWS = `${THREADS}.querySelectorAll('.sidebar-chat-row')`;
const WANTED = "shop-app task 3";
const STATE = `({
	path: location.pathname,
	title: document.querySelector('.session-title')?.textContent ?? null,
	layout: document.querySelector('.welcome-panel')?.getAttribute('data-layout'),
	model: document.querySelector('#session-harness-select')?.textContent?.trim() ?? null,
	stopButton: Boolean(document.querySelector('button[aria-label="Stop"]')),
	launcher: Boolean(document.querySelector('.session-launcher')),
	composer: Boolean(document.querySelector('.session-composer')),
	messages: document.querySelectorAll('.session-message').length,
	queued: document.querySelectorAll('[data-queued="true"]').length,
	recover: document.querySelector('[data-chat-recover]')?.textContent ?? null,
	appError: document.querySelector('[data-app-error]')?.textContent?.slice(0, 200) ?? null,
	bodyChars: document.body.innerText.length,
	status: [...document.querySelectorAll('[role=status]')].map(e => e.textContent.trim().slice(0, 80)),
	toasts: [...document.querySelectorAll('[data-sonner-toast]')].map(e => e.textContent.slice(0, 100)),
	historyShown: document.body.innerText.includes(${JSON.stringify(WANTED)}),
	answers: (document.body.innerText.match(/Hello there, friend\\./g) || []).length,
	tail: document.body.innerText.slice(-260)
})`;

const app = launch({
	profile,
	origin: stack.origin,
	port: Number(values.port),
	home: join(out, "home"),
	modelUrl: stack.modelUrl,
	extraEnv: {
		YTIMESY_LOCAL_FIRST: "*",
		...(values["local-only"] ? { YTIMESY_LOCAL_ONLY: "*" } : {}),
		YTIMESY_DEV_AUTO_RECOVERY_FILE: join(out, "recovery.txt"),
		YTIMESY_DEV_AUTO_CONFIRM: "1",
		YTIMESY_DEV_HIDE_WINDOW: "1",
		YTIMESY_AGENT_SESSIONS_HOME: fixture.home,
	},
});
let c: Cdp | undefined;
try {
	const target = await pageTarget(Number(values.port), 90_000);
	c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Network.enable");
	await c.send("Runtime.enable");
	await c.send("Page.enable");
	await c.send("Log.enable");
	const consoleLines: unknown[] = [];
	report.console = consoleLines;
	const serverFns: unknown[] = [];
	report.serverFns = serverFns;
	c.on("Runtime.exceptionThrown", (p) =>
		consoleLines.push({
			at: Date.now(),
			exception:
				p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text,
		}),
	);
	c.on("Runtime.consoleAPICalled", (p) => {
		if (p.type !== "error" && p.type !== "warning") return;
		consoleLines.push({
			at: Date.now(),
			[p.type]: (p.args ?? [])
				.map((a: { value?: unknown; description?: string }) =>
					String(a.value ?? a.description ?? "").slice(0, 1500),
				)
				.join(" "),
		});
	});
	c.on("Log.entryAdded", (p) => {
		if (p.entry?.level === "error")
			consoleLines.push({
				at: Date.now(),
				log: p.entry.text,
				url: p.entry.url,
			});
	});
	const requests = new Map<string, string>();
	c.on("Network.requestWillBeSent", (p) => {
		if (String(p.request?.url).includes("/_serverFn/"))
			requests.set(p.requestId, p.request.url);
	});
	c.on("Network.loadingFinished", (p) => {
		const url = requests.get(p.requestId);
		if (!url || !recording) return;
		void c
			?.send("Network.getResponseBody", { requestId: p.requestId })
			.then((r: { body: string }) =>
				serverFns.push({
					at: Date.now(),
					url: url.slice(
						url.indexOf("/_serverFn/"),
						url.indexOf("/_serverFn/") + 120,
					),
					body: r.body.slice(0, 700),
				}),
			)
			.catch(() => undefined);
	});
	await c.send("Fetch.enable", {
		patterns: [
			{ urlPattern: "*api/github/repositories*" },
			...(values.hold ? [{ urlPattern: "*/_serverFn/*" }] : []),
		],
	});
	c.on("Fetch.requestPaused", (p) => {
		if (String(p.request?.url).includes("/_serverFn/")) {
			// The first POST after the click is the queued row's own call.
			if (holding && !held && p.request.method === "POST") {
				held = p.requestId;
				return;
			}
			void c
				?.send("Fetch.continueRequest", { requestId: p.requestId })
				.catch(() => undefined);
			return;
		}
		void c?.send("Fetch.fulfillRequest", {
			requestId: p.requestId,
			responseCode: 200,
			responseHeaders: [{ name: "content-type", value: "application/json" }],
			body: Buffer.from(
				JSON.stringify({
					repositories: [],
					installationUrl: "https://example.invalid",
				}),
			).toString("base64"),
		});
	});
	await waitFor(c, COMPOSER, 60_000);
	for (let i = 0; i < 120; i++) {
		const open = await c
			.eval<boolean>(
				`window.ytimesyDesktop.chats.list().then(r => r.available)`,
			)
			.catch(() => false);
		if (open) break;
		await delay(500);
	}
	await delay(2500);

	// ---- the bulk import, then open one imported chat
	await c.eval(`window.ytimesyDesktop.local.agentSessions.importStart()`);
	const started = Date.now();
	for (;;) {
		const status = await c.eval<{
			phase: string;
			imported: number;
			loading: number;
		}>(`window.ytimesyDesktop.local.agentSessions.importStatus()`);
		if (
			status.phase !== "running" &&
			status.imported >= TOTAL &&
			status.loading === 0
		)
			break;
		if (Date.now() - started > 240_000) throw new Error("import too slow");
		await delay(800);
	}
	await c.eval(
		`(() => { const b = document.querySelector('.left-sidebar-toggle'); if (document.documentElement.dataset.sidebar !== 'open') b?.click(); })()`,
		false,
	);
	await waitFor(c, THREADS, 30_000);
	await waitFor(c, `${ROWS}.length >= 5`, 60_000);
	await c.eval(
		`document.querySelector('.sidebar-view-trigger')?.click()`,
		false,
	);
	await waitFor(c, `document.querySelector('.sidebar-view-menu')`);
	await c.eval(
		`(() => { const s = [...document.querySelectorAll('.sidebar-view-section')].find(e => e.querySelector('.sidebar-view-heading')?.textContent === 'Group by'); [...s.querySelectorAll('button')].find(e => e.textContent.trim() === 'Project')?.click(); })()`,
		false,
	);
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	await delay(800);
	const superAgentPath = await c.eval<string>("location.pathname", false);
	const targetRow = `[...${ROWS}].find(r => r.querySelector('.sidebar-chat-title')?.textContent === ${JSON.stringify(WANTED)})`;
	// The left sidebar open (Escape or a viewport override may have closed it).
	await c.eval(
		`(() => { if (document.documentElement.dataset.sidebar !== 'open') document.querySelector('.left-sidebar-toggle')?.click(); })()`,
		false,
	);
	await waitFor(c, `${THREADS}?.getClientRects().length`, 10_000);
	await delay(600);
	report.sidebarState = await c.eval(
		`document.documentElement.dataset.sidebar`,
		false,
	);
	report.targetRowFound = await waitFor(c, targetRow, 30_000);
	if (!report.targetRowFound)
		report.rowTitles = await c.eval(
			`[...${ROWS}].map(r => r.querySelector('.sidebar-chat-title')?.textContent)`,
			false,
		);
	report.clicked = await click(
		c,
		`(${targetRow})?.querySelector('button.sidebar-chat')`,
	);
	await waitFor(
		c,
		`location.pathname !== ${JSON.stringify(superAgentPath)}`,
		15_000,
	);
	await delay(2500);
	report.opened = await c.eval(STATE, false);
	await snap(c, "03-opened");

	// ---- a local model, then a first message
	await c.eval(
		`document.querySelector('#session-harness-select')?.click()`,
		false,
	);
	report.localModelListed = await waitFor(
		c,
		`document.querySelector('[data-local-source] [data-model-option]')`,
		15_000,
	);
	report.routes = await c.eval(
		`[...document.querySelectorAll('[data-local-source] [data-model-option]')].map(e => e.closest('[data-local-source]').getAttribute('data-local-source') + ' | ' + e.textContent.trim().slice(0, 60))`,
		false,
	);
	report.routePicked = await c.eval(
		`(() => { const all = [...document.querySelectorAll('[data-local-source] [data-model-option]')]; const want = ${JSON.stringify(values.route ?? "")}; const o = want ? all.find(e => new RegExp(want, 'i').test(e.closest('[data-local-source]').getAttribute('data-local-source') + ' ' + e.textContent)) : all[0]; if (!o) return null; o.click(); return o.textContent.trim().slice(0, 60); })()`,
		false,
	);
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	const send = async (text: string) => {
		await c?.eval(`${COMPOSER}.focus()`, false);
		await c?.send("Input.insertText", { text });
		for (let i = 0; i < 3; i++) {
			await delay(400);
			await press(c as Cdp, { key: "Enter", code: "Enter", vk: 13 });
			if (
				await waitFor(
					c as Cdp,
					`document.body.innerText.includes(${JSON.stringify(text)})`,
					6000,
				)
			)
				return true;
		}
		return false;
	};
	report.firstSent = await send("First message after import");
	report.firstAnswer = await waitFor(
		c,
		`document.body.innerText.includes(${JSON.stringify(ANSWER)}) || /not signed in|could not start/i.test(document.body.innerText)`,
		60_000,
	);
	await delay(4000);
	report.afterFirst = await c.eval(STATE, false);
	const chatPath = await c.eval<string>("location.pathname", false);

	// ---- a slow (or failing) turn, a message behind it (queued), then the queued row's button
	setDelay(values.hold ? 12_000 : 120_000);
	report.slowSent = await send("Slow one please");
	report.running = await waitFor(
		c,
		`document.querySelector('button[aria-label="Stop"]')`,
		30_000,
	);
	await delay(2500);
	report.beforeQueued = await c.eval(STATE, false);
	report.queuedSent = await send("Queued behind the slow one");
	report.queuedShown = await waitFor(
		c,
		`document.querySelector('[data-queued="true"]')`,
		20_000,
	);
	await delay(2500);
	report.beforeAction = await c.eval(STATE, false);
	await snap(c, "10-queued");
	recording = true;
	const button =
		values.action === "send"
			? `document.querySelector('button[aria-label="Send queued message"]')`
			: `document.querySelector('button[aria-label="Remove queued message"]')`;
	report.action = values.action;
	report.buttonFound = await c.eval(`Boolean(${button})`, false);
	holding = Boolean(values.hold);
	await c.eval(`${button}?.click()`, false);
	if (values.hold) {
		// Both turns end (the waiting message is still the computer's: it starts and ends too).
		let quiet = 0;
		const end = Date.now() + 90_000;
		while (quiet < 6 && Date.now() < end) {
			await delay(500);
			quiet = (await c.eval<boolean>(
				`Boolean(document.querySelector('button[aria-label="Stop"]'))`,
				false,
			))
				? 0
				: quiet + 1;
		}
		report.beforeAnswer = await c.eval(STATE, false);
		await snap(c, "10b-turns-ended-answer-held");
		report.heldRequest = Boolean(held);
		holding = false;
		if (held) await c.send("Fetch.continueRequest", { requestId: held });
	}
	const marks: Record<string, unknown> = {};
	let elapsed = 0;
	for (const ms of [300, 1200, 3000, 8000]) {
		await delay(ms - elapsed);
		elapsed = ms;
		marks[`t${ms}`] = await c.eval(STATE, false);
		await snap(c, `11-after-${values.action}-${ms}`);
	}
	report.afterAction = marks;
	report.chatPath = chatPath;
	report.sameChatAfter =
		(await c.eval<string>("location.pathname", false)) === chatPath;
	// ---- the page's own problems reach the app's local diagnostics log, content-free
	await c.eval(
		`(() => { const e = new TypeError('secret chat text'); window.dispatchEvent(new ErrorEvent('error', { error: e })); window.ytimesyDesktop.diagnostics?.report({ type: 'chat-blank', chatKind: 'imported', action: 'queued-' + ${JSON.stringify(values.action)}, route: location.pathname, text: 'secret chat text' }); })()`,
		false,
	);
	await delay(1500);
	try {
		const log = readFileSync(join(profile, "diagnostics-log.json"), "utf8");
		report.rendererEvents = (
			JSON.parse(log) as { surface: string; type: string }[]
		).filter((event) => event.surface === "desktop-renderer");
		report.logLeaks =
			/secret|chat text/.test(log) ||
			log.includes(chatPath.split("/").at(-1) ?? "~");
	} catch (error) {
		report.rendererEvents = String(error);
	}
	report.html = await c.eval(
		`document.querySelector('main')?.outerHTML.slice(0, 3000) ?? document.body.outerHTML.slice(0, 3000)`,
		false,
	);
} finally {
	c?.close();
	app.kill();
	writeFileSync(
		join(shots, `queued-imported-${values.action}-report.json`),
		JSON.stringify(report, null, 2),
	);
	console.log(JSON.stringify(report, null, 2));
}
