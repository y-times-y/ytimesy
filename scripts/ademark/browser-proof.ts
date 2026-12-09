// The desktop app's built-in browser for the local agent, in the real app (hidden window, throwaway
// profile, ports and database; a throwaway http server on 127.0.0.1 for the pages):
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/browser-proof.ts --out <dir> --shots <dir> [--port 19741]
//
// Needs stack.ts and `measure.ts --tests setup` in the same --out. A scripted model (the stack's
// <out>/model-script.json) calls browser_open, browser_js, browser_screenshot, browser_fill, browser_type
// and browser_click in a chat on this computer; the stack logs what each tool answered
// (<out>/tool-results.jsonl). Proves: (1) the Browser tab opens by itself when the agent first uses
// the browser and shows the page, the results reach the model, the tool cards show in the
// transcript; (2) click at coordinates, type and fill through the browser helper; (3) Stop ends the call in flight and later calls fail
// with a readable reason until Hand back; (4) a page the person is not looking at is still driven;
// (5) file:, ftp: and javascript: addresses are refused. Page screenshots only (CDP
// Page.captureScreenshot: the app window; the page itself is checked through the tool's own
// screenshot, saved by the stack); never the screen. Every step has a timeout and prints its name.
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import http from "node:http";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import { Cdp, copyProfile, launch, pageTarget } from "./lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		shots: { type: "string" },
		port: { type: "string", default: "19741" },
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
	databaseUrl?: string;
};
// A project with Y on makes every chat a delegating Y (no browser tools of its own); the proof wants a
// builder chat, as the other proofs do: Y off for the stack's projects.
if (stack.databaseUrl) {
	const db = new pg.Client({ connectionString: stack.databaseUrl });
	await db.connect();
	await db.query("update project set y_enabled=false");
	await db.end();
}
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"]')`;
const report: Record<string, unknown> = {};
const steps: string[] = [];
const OVERALL_MS = 420_000;
const startedAt = Date.now();
const step = (name: string) => {
	steps.push(`${Math.round((Date.now() - startedAt) / 1000)}s ${name}`);
	console.log(`step ${name}`);
	if (Date.now() - startedAt > OVERALL_MS) throw new Error("overall timeout");
};

// ---- the pages the agent opens --------------------------------------------------
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Proof page</title></head>
<body style="font:18px sans-serif;padding:24px">
<h1>Hello from the proof page</h1>
<p><label for="name">Your name</label> <input id="name" autocomplete="off"></p>
<p><button id="go" type="button">Reveal</button></p>
<p id="typed">typed: (nothing)</p>
<p id="out">not clicked</p>
<script>
document.getElementById('name').addEventListener('input', e => { document.getElementById('typed').textContent = 'typed: ' + e.target.value; });
document.getElementById('go').addEventListener('click', () => { document.getElementById('out').textContent = 'Button clicked'; });
</script></body></html>`;
let slowHits = 0;
const pages = http.createServer((request, response) => {
	if (request.url?.startsWith("/slow")) {
		slowHits++;
		const timer = setTimeout(() => {
			response.setHeader("content-type", "text/html");
			response.end("<title>Slow page</title><h1>Slow page</h1>");
		}, 25_000);
		request.on("close", () => clearTimeout(timer));
		return;
	}
	response.setHeader("content-type", "text/html");
	response.end(PAGE);
});
await new Promise<void>((done) => pages.listen(0, "127.0.0.1", done));
const base = `http://127.0.0.1:${(pages.address() as { port: number }).port}`;

// ---- the scripted model ---------------------------------------------------------
const open = (url: string) => ({ tool: "browser_open", input: { url } });
/** The page's text, state and the centre of a control (as {x, y}), through browser_js. */
const read = {
	tool: "browser_js",
	input: {
		expression:
			"({ typed: document.getElementById('typed').textContent, out: document.getElementById('out').textContent, name: document.getElementById('name').value })",
	},
};
const centre = (selector: string) => ({
	tool: "browser_js",
	input: {
		expression: `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`,
	},
});
const click = { tool: "browser_click", input: { x: "$JS[x]", y: "$JS[y]" } };
const SCRIPT = {
	BP1: [
		open(`${base}/`),
		{ tool: "browser_page_info", input: {} },
		{ tool: "browser_screenshot", input: {} },
		{ text: "Opened the proof page." },
	],
	BP2: [
		open(`${base}/`),
		centre("#name"),
		click,
		{ tool: "browser_type", input: { text: "Ada Lovelace" } },
		centre("#go"),
		click,
		read,
		{ text: "Filled the form." },
	],
	BP3: [open(`${base}/slow`), read, { text: "After stop." }],
	BP4: [open(`${base}/`), { text: "Tried while the person had control." }],
	BP5: [
		open(`${base}/`),
		{ tool: "browser_fill", input: { selector: "#name", text: "Grace" } },
		centre("#go"),
		click,
		read,
		{ text: "Drove the page that was not on screen." },
	],
	BP6: [
		open("file:///etc/hosts"),
		open("ftp://127.0.0.1/x"),
		open("javascript:alert(1)"),
		{ text: "Refused the addresses." },
	],
	BP7: [open(`${base}/`), read, { text: "Back in use after hand back." }],
};
writeFileSync(join(out, "model-script.json"), JSON.stringify(SCRIPT));

// ---- the app ----------------------------------------------------------------------
const profile = join(out, "profile-browser-proof");
copyProfile(join(out, "profile-base"), profile);
const REPO = join(out, "home", "browser-proof-repo");
void REPO;
const app = launch({
	profile,
	origin: stack.origin,
	port: Number(values.port),
	home: join(out, "home"),
	modelUrl: stack.modelUrl,
	extraEnv: {
		YTIMESY_LOCAL_FIRST: "*",
		YTIMESY_DEV_AUTO_RECOVERY_FILE: join(out, "recovery.txt"),
		YTIMESY_DEV_AUTO_CONFIRM: "1",
		YTIMESY_DEV_HIDE_WINDOW: "1",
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
		await delay(80);
	}
}
async function snap(c: Cdp, name: string) {
	const { data } = await c.send<{ data: string }>("Page.captureScreenshot", {
		format: "png",
	});
	writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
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
async function clickAt(c: Cdp, selector: string) {
	const box = await c.eval<{ x: number; y: number } | null>(
		`(() => { const e = ${selector}; if (!e) return null; e.scrollIntoView({block:'center'}); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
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
	return true;
}
async function clickText(c: Cdp, selector: string, text: string) {
	const ok = await c.eval<boolean>(
		`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => (e.textContent||'').trim().includes(${JSON.stringify(text)})); if (!el) return false; el.click(); return true; })()`,
		false,
	);
	if (!ok) throw new Error(`no ${selector} with text ${text}`);
}
/** "This computer" and its first model in the new-chat composer. */
async function chooseLocal(c: Cdp) {
	// The page re-renders while it hydrates: click until the place menu is open.
	for (let attempt = 0; attempt < 20; attempt++) {
		await c.eval(
			`document.querySelector('[data-kind=where-it-runs] button')?.click()`,
			false,
		);
		if (
			await waitFor(
				c,
				`[...document.querySelectorAll('[role=option]')].some(e=>e.textContent.includes('This computer'))`,
				3000,
			)
		)
			break;
	}
	await clickText(c, "[role=option]", "This computer");
	await waitFor(c, `document.querySelector('#session-harness-select')`);
	// The picker opens on the first click once the catalog is loaded; open it again until it lists options.
	for (let attempt = 0; attempt < 8; attempt++) {
		if (
			await c.eval<boolean>(
				`Boolean(document.querySelector('[data-local-source] [data-model-option]'))`,
				false,
			)
		)
			break;
		await c.eval(
			`document.querySelector('#session-harness-select')?.click()`,
			false,
		);
		if (
			await waitFor(
				c,
				`document.querySelector('[data-local-source] [data-model-option]')`,
				6000,
			)
		)
			break;
	}
	// The scripted model answers as an API model: never a Claude Code option (that one is the CLI's own login).
	report.modelOptions = await c.eval<string[]>(
		`[...document.querySelectorAll('[data-local-source] [data-model-option]')].map(e => e.closest('[data-local-source]').getAttribute('data-local-source') + ' | ' + e.textContent.trim().slice(0, 40))`,
		false,
	);
	await c.eval(
		`(() => { const all = [...document.querySelectorAll('[data-local-source] [data-model-option]')]; const src = (e) => e.closest('[data-local-source]').getAttribute('data-local-source'); (all.find(e => !/claude/i.test(src(e) + e.textContent)) || all[0]).click(); })()`,
		false,
	);
	await waitFor(c, `document.querySelector('[data-kind=local-folder]')`);
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
}
async function submit(c: Cdp, leaves: string) {
	for (let attempt = 0; attempt < 3; attempt++) {
		await delay(400);
		await c.eval(`${COMPOSER}?.focus()`, false);
		await press(c, { key: "Enter", code: "Enter", vk: 13 });
		const end = Date.now() + 6000;
		while (Date.now() < end) {
			if (await c.eval<boolean>(leaves, false).catch(() => false)) return;
			await delay(100);
		}
	}
}
async function sendNew(c: Cdp, text: string) {
	await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 4 | 8 });
	await waitFor(
		c,
		`document.querySelector('textarea[placeholder^="What would you like"]')`,
	);
	await chooseLocal(c);
	await c.eval(`${COMPOSER}.focus()`, false);
	await c.send("Input.insertText", { text });
	await submit(
		c,
		`!document.querySelector('textarea[placeholder^="What would you like"]')`,
	);
}
async function sendFollowUp(c: Cdp, text: string) {
	await waitFor(
		c,
		`document.querySelector('textarea[placeholder^="Follow up"]')`,
	);
	await c.eval(`${COMPOSER}.focus()`, false);
	await c.send("Input.insertText", { text });
	await delay(300);
	await press(c, { key: "Enter", code: "Enter", vk: 13 });
}
const bodyHas = (text: string) =>
	`document.body.innerText.includes(${JSON.stringify(text)})`;

type ToolResult = { at: number; id: string; name: string; text: string };
function toolResults(since: number): ToolResult[] {
	const file = join(out, "tool-results.jsonl");
	if (!existsSync(file)) return [];
	return readFileSync(file, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as ToolResult)
		.filter((r) => r.at >= since);
}
const short = (r: ToolResult) => ({
	tool: r.name,
	text: r.text.slice(0, 300),
});
const BROWSER_STATE = `(() => { const s = document.querySelector('section.browser-inspector'); return { tab: Boolean(s), emptyArea: s?.querySelector('.browser-area')?.getAttribute('data-empty') ?? null, banner: s?.querySelector('.browser-banner')?.getAttribute('data-kind') ?? null, bannerText: s?.querySelector('.browser-banner')?.textContent?.trim() ?? null, address: s?.querySelector('input[aria-label=Address]')?.value ?? null }; })()`;

let c: Cdp | undefined;
try {
	step("connect");
	const target = await pageTarget(Number(values.port), 90_000);
	c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Network.enable");
	await c.send("Runtime.enable");
	await c.send("Page.enable");
	await c.send("Fetch.enable", {
		patterns: [{ urlPattern: "*api/github/repositories*" }],
	});
	c.on("Fetch.requestPaused", (p) => {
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
		const ready = await c
			.eval<boolean>(
				`window.ytimesyDesktop.chats.list().then(r => r.available)`,
			)
			.catch(() => false);
		if (ready) break;
		await delay(500);
	}
	await delay(2500);
	await c.eval(
		`(() => { const b=[...document.querySelectorAll('button')].find(e=>e.textContent.trim()==='Continue'); if (b) b.click(); })()`,
		false,
	);

	// ---- (1) the tab opens by itself, the results reach the model, the cards show
	step("1 send BP1");
	let since = Date.now();
	report.beforeSend = await c.eval(BROWSER_STATE, false);
	await sendNew(c, "BP1 open the proof page and look at it");
	report.afterSend = await waitFor(
		c,
		`document.querySelector('section.browser-inspector')`,
		20_000,
	).then((tab) => ({ browserTabOpenedByItself: tab }));
	await snap(c, "01-sent");
	const answered1 = await waitFor(c, bodyHas("Opened the proof page."), 90_000);
	await delay(1500);
	report.item1 = {
		answered: answered1,
		browser: await c.eval(BROWSER_STATE, false),
		tools: toolResults(since).map(short),
		cards: await c.eval<string[]>(
			`[...document.querySelectorAll('main *')].filter(e => e.children.length === 0 && /browser|Opened|Screenshot|snapshot/i.test(e.textContent || '')).map(e => e.textContent.trim().slice(0, 80)).slice(0, 12)`,
			false,
		),
	};
	await snap(c, "02-tab-opened");

	// ---- (2) click and type through refs
	step("2 BP2");
	since = Date.now();
	await sendFollowUp(c, "BP2 fill in the form and press the button");
	const answered2 = await waitFor(c, bodyHas("Filled the form."), 90_000);
	await delay(1000);
	const results2 = toolResults(since);
	const lastSnap = [...results2]
		.reverse()
		.find((r) => r.name === "browser_js" && r.text.includes('"typed"'));
	report.item2 = {
		answered: answered2,
		tools: results2.map(short),
		finalSnapshotShowsTyped: Boolean(
			lastSnap?.text.includes("typed: Ada Lovelace"),
		),
		finalSnapshotShowsClick: Boolean(lastSnap?.text.includes("Button clicked")),
	};
	await snap(c, "03-form");

	// ---- (4) a page the person is not looking at is still driven
	step("4 hide the tab, BP5");
	await c.eval(
		`(() => { const tab = [...document.querySelectorAll('[role=tab], button')].find(e => /overview/i.test(e.getAttribute('aria-label') || '') || /^Overview$/.test((e.textContent||'').trim())); tab?.click(); return Boolean(tab); })()`,
		false,
	);
	await delay(800);
	const hiddenState = await c.eval(BROWSER_STATE, false);
	since = Date.now();
	await sendFollowUp(c, "BP5 use the page again while it is hidden");
	const answered5 = await waitFor(
		c,
		bodyHas("Drove the page that was not on screen."),
		90_000,
	);
	await delay(1000);
	const results5 = toolResults(since);
	const snap5 = [...results5]
		.reverse()
		.find((r) => r.name === "browser_js" && r.text.includes('"typed"'));
	report.item4 = {
		tabShownBeforeSend: (hiddenState as { tab: boolean }).tab,
		answered: answered5,
		tools: results5.map(short),
		finalSnapshotShowsClick: Boolean(snap5?.text.includes("Button clicked")),
		browserAfter: await c.eval(BROWSER_STATE, false),
	};
	await snap(c, "04-hidden-drive");

	// ---- (3) Stop ends the call in flight; later calls fail readably until Hand back
	step("3 BP3 stop");
	if (
		!(await c.eval<boolean>(
			`Boolean(document.querySelector('section.browser-inspector'))`,
			false,
		))
	) {
		// open the Browser tab by its panel control when the last step left it closed
		await c.eval(
			`(() => { const b = [...document.querySelectorAll('button, [role=tab]')].find(e => /browser/i.test(e.getAttribute('aria-label') || e.title || e.textContent || '')); b?.click(); })()`,
			false,
		);
	}
	since = Date.now();
	await sendFollowUp(c, "BP3 open the slow page");
	const sawBanner = await waitFor(
		c,
		`document.querySelector('.browser-banner[data-kind=agent]')`,
		60_000,
	);
	// The call is in flight once the page server has the request for the slow page.
	for (let i = 0; i < 300 && slowHits === 0; i++) await delay(100);
	report.slowPageRequested = slowHits > 0;
	await delay(1500);
	await snap(c, "05-agent-using");
	const bannerBefore = await c.eval(BROWSER_STATE, false);
	const stopClicked = await clickAt(
		c,
		`document.querySelector('.browser-banner[data-kind=agent] button')`,
	);
	const answered3 = await waitFor(c, bodyHas("After stop."), 60_000);
	await delay(800);
	const results3 = toolResults(since);
	await snap(c, "06-after-stop");
	report.item3 = {
		sawAgentBanner: sawBanner,
		bannerBefore,
		stopClicked,
		answered: answered3,
		tools: results3.map(short),
		userBanner: await c.eval(BROWSER_STATE, false),
	};

	// the person still has control: a new turn's browser calls fail with a readable reason
	step("3b BP4 while the person has control");
	since = Date.now();
	await sendFollowUp(c, "BP4 try to open a page");
	const answered4 = await waitFor(
		c,
		bodyHas("Tried while the person had control."),
		60_000,
	);
	await delay(800);
	report.item3b = { answered: answered4, tools: toolResults(since).map(short) };

	// Hand back, then the browser works again
	step("3c hand back, BP7");
	const handed = await clickAt(
		c,
		`document.querySelector('.browser-banner[data-kind=user] button')`,
	);
	await delay(800);
	since = Date.now();
	await sendFollowUp(c, "BP7 use the browser again");
	const answered7 = await waitFor(
		c,
		bodyHas("Back in use after hand back."),
		90_000,
	);
	await delay(800);
	report.item3c = {
		handBackClicked: handed,
		answered: answered7,
		tools: toolResults(since).map(short),
		browser: await c.eval(BROWSER_STATE, false),
	};
	await snap(c, "07-after-hand-back");

	// ---- (5) address policy
	step("5 BP6 addresses");
	since = Date.now();
	await sendFollowUp(c, "BP6 open file and other schemes");
	const answered6 = await waitFor(c, bodyHas("Refused the addresses."), 90_000);
	await delay(800);
	report.item5 = { answered: answered6, tools: toolResults(since).map(short) };
	await snap(c, "08-refusals");

	// the agent's own screenshot of the page (from the tool result, saved by the stack)
	report.toolImages = (await import("node:fs"))
		.readdirSync(out)
		.filter((f) => f.startsWith("tool-image-"));
	for (const f of report.toolImages as string[])
		copyFileSync(join(out, f), join(shots, f));
} catch (error) {
	report.error = String(error);
	if (c) await snap(c, "99-error").catch(() => undefined);
} finally {
	report.steps = steps;
	c?.close();
	await app.quit().catch(() => app.kill());
	pages.closeAllConnections();
	pages.close();
	writeFileSync(join(shots, "report.json"), JSON.stringify(report, null, 2));
	console.log(JSON.stringify(report, null, 2));
}
