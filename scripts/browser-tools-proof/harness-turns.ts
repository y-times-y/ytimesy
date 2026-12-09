// Real turns on ytimesy's own agent loop (the lean harness) with this Mac's ChatGPT-plan login, driving the
// built-in browser through the browser helper. Hidden unpackaged desktop app, own profile (a copy of the
// stack's profile-base), own debug port, mock keychain (lib.ts), and the REAL HOME (the app adopts the Codex
// login itself; this script never reads or copies an auth file). Tiny prompts, a handful of real turns.
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/browser-tools-proof/harness-turns.ts --out <stack dir> \
//     --scenario greet|two|stop [--route codex|claude] [--y off|on] [--port 9941] [--shots <dir>]
//
// Needs stack.ts running in --out and `measure.ts --tests setup` run there once. Page screenshots only (CDP).
// Folders: two temp git folders given with --folders a,b (made by the caller).
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import { Cdp, copyProfile, type Launched, launch, pageTarget, tree } from "../ademark/lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		scenario: { type: "string", default: "greet" },
		route: { type: "string", default: "codex" },
		y: { type: "string", default: "off" },
		port: { type: "string", default: "9941" },
		shots: { type: "string", default: "/private/tmp/harness-qa/shots" },
		folders: { type: "string", default: "/private/tmp/harness-qa/temp1,/private/tmp/harness-qa/temp2" },
		model: { type: "string", default: "luna" },
	},
});
if (!values.out) throw new Error("--out <stack dir> is required");
const out = resolve(values.out);
const route = values.route === "claude" ? "claude" : "codex";
const scenario = String(values.scenario);
const port = Number(values.port);
const shots = resolve(String(values.shots), `${route}-${scenario}`);
mkdirSync(shots, { recursive: true });
const folders = String(values.folders).split(",");
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	databaseUrl?: string;
};
const work = join(out, `harness-${route}-${scenario}`);
rmSync(work, { recursive: true, force: true });
mkdirSync(join(work, "no-sessions"), { recursive: true });
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"]')`;
const report: Record<string, unknown> = { route, scenario, y: values.y };
let app: Launched | undefined;

// ---- the throwaway pages ------------------------------------------------------------
const hits: string[] = [];
const FORM = `<!doctype html><html><head><meta charset="utf-8"><title>Greeter</title></head>
<body style="font:18px sans-serif;padding:24px"><h1>Greeter</h1>
<p><label for="name">Name</label> <input id="name" autocomplete="off"></p>
<p><button id="submit" type="button" style="padding:8px 18px">Submit</button></p>
<p id="result">No result yet</p>
<script>
document.getElementById('submit').addEventListener('click', async () => {
  const name = document.getElementById('name').value;
  const r = await fetch('/submit?name=' + encodeURIComponent(name));
  document.getElementById('result').textContent = await r.text();
});
</script></body></html>`;
const markers: Record<string, string> = { a: "ALPHA-7131", b: "BRAVO-4242" };
const pageServer = http.createServer((request, response) => {
	const url = new URL(request.url ?? "/", "http://x");
	if (url.pathname === "/slow") {
		hits.push("slow");
		const timer = setTimeout(() => {
			response.setHeader("content-type", "text/html");
			response.end("<title>Slow</title><h1>Slow page</h1>");
		}, 40_000);
		request.on("close", () => clearTimeout(timer));
		return;
	}
	if (url.pathname === "/a" || url.pathname === "/b") {
		const key = url.pathname.slice(1);
		hits.push(`page-${key}`);
		// Held open for a while so both chats' helpers are alive together.
		setTimeout(() => {
			response.setHeader("content-type", "text/html");
			response.end(
				`<!doctype html><title>Page ${key}</title><h1 id="m">Marker ${markers[key]}</h1>`,
			);
		}, 6000);
		return;
	}
	if (url.pathname === "/submit") {
		const name = url.searchParams.get("name") ?? "";
		hits.push(name);
		response.setHeader("content-type", "text/plain");
		return response.end(`Greeting for ${name}: code ${name.length * 1031 + 17}`);
	}
	response.setHeader("content-type", "text/html");
	response.end(FORM);
});
await new Promise<void>((done) => pageServer.listen(0, "127.0.0.1", done));
const base = `http://127.0.0.1:${(pageServer.address() as { port: number }).port}`;
report.page = base;

// ---- helpers over the app's page -----------------------------------------------------
async function waitFor(c: Cdp, expression: string, timeoutMs = 30_000) {
	const end = Date.now() + timeoutMs;
	for (;;) {
		try {
			if (await c.eval<boolean>(`Boolean(${expression})`, false)) return true;
		} catch {
			// navigating
		}
		if (Date.now() > end) return false;
		await delay(100);
	}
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
async function shot(c: Cdp, name: string) {
	try {
		const { data } = await c.send<{ data: string }>("Page.captureScreenshot", {
			format: "png",
		});
		writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
	} catch {
		// best effort
	}
}
async function sendText(c: Cdp, message: string) {
	for (let attempt = 0; attempt < 8; attempt++) {
		await waitFor(c, COMPOSER, 15_000);
		await c.eval(`${COMPOSER}?.focus()`, false);
		await c.eval(`${COMPOSER}?.select()`, false);
		await c.send("Input.insertText", { text: message });
		await delay(300);
		if ((await c.eval<string>(`${COMPOSER}?.value`, false)) !== message)
			continue;
		await press(c, { key: "Enter", code: "Enter", vk: 13 });
		if (await waitFor(c, `(${COMPOSER}?.value ?? "") === ""`, 3000))
			return true;
	}
	return false;
}
const wanted = route === "claude" ? "claude" : String(values.model);
/** A new chat on this computer: where, model, folder. Returns the label of the model picked. */
async function newChat(c: Cdp, folderPath: string) {
	for (let attempt = 0; attempt < 10; attempt++) {
		await delay(1500);
		await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
		if (await waitFor(c, `document.querySelector('[data-kind=where-it-runs]')`, 4000))
			break;
	}
	await c.eval(`document.querySelector('[data-kind=where-it-runs] button').click()`, false);
	await waitFor(c, `[...document.querySelectorAll('[role=option]')].some(e=>e.textContent.includes('This computer'))`);
	await c.eval(`[...document.querySelectorAll('[role=option]')].find(e=>e.textContent.includes('This computer')).click()`, false);
	await waitFor(c, `document.querySelector('#session-harness-select')`);
	await waitFor(c, `document.querySelector('[data-kind=local-folder]')`, 20_000);
	// The folder first (it can reset the model), then the model, then check what the chip says.
	const name = folderPath.split("/").pop() as string;
	await c.eval(`document.querySelector('[data-kind=local-folder] button, [data-kind=local-folder] [role=combobox]').click()`, false);
	await waitFor(c, `[...document.querySelectorAll('[role=option]')].some(e=>e.textContent.trim()===${JSON.stringify(name)})`, 8000);
	const folderClicked = await c.eval<boolean>(
		`(() => { const o=[...document.querySelectorAll('[role=option]')].find(e=>e.textContent.trim()===${JSON.stringify(name)}); if(!o) return false; o.click(); return true; })()`,
		false,
	);
	if (!folderClicked) throw new Error(`folder ${name} not offered`);
	await delay(1500);
	const want = route === "claude" ? "Claude" : "Luna";
	let picked = "";
	for (let attempt = 0; attempt < 6; attempt++) {
		await c.eval(`document.querySelector('#session-harness-select')?.click()`, false);
		await waitFor(c, `document.querySelector('[data-model-option]')`, 8000);
		if (route === "codex") {
			await waitFor(c, `document.querySelector('button[aria-label=Codex]')`, 30_000);
			await c.eval(`document.querySelector('button[aria-label=Codex]')?.click()`, false);
			await delay(800);
		}
		if (!report.modelOptions)
			report.modelOptions = await c.eval<string[]>(
				`[...document.querySelectorAll('[data-local-source] [data-model-option]')].map(e => e.closest('[data-local-source]').getAttribute('data-local-source') + ' | ' + e.textContent.trim().slice(0, 60))`,
				false,
			);
		await c.eval(
			`(() => { const o = [...document.querySelectorAll('[data-model-option]')].find(e => /${want}/i.test(e.textContent)${route === "claude" ? " && /Sonnet|Haiku/i.test(e.textContent)" : ""}); if (o) o.click(); })()`,
			false,
		);
		await delay(2500);
		const chip = await c.eval<string>(`document.querySelector('#session-harness-select')?.innerText || ''`, false);
		if (new RegExp(want, "i").test(chip)) {
			picked = chip;
			break;
		}
		await delay(2000);
	}
	if (!picked) throw new Error("the model choice did not stick");
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	return picked;
}

// ---- the app's helper processes, sampled from outside ----------------------------------
type Helper = { pid: number; ppid: number; home: string; underApp: boolean };
function helpers(): Helper[] {
	let text = "";
	try {
		text = execFileSync("ps", ["-axo", "pid=,ppid=,command="], {
			encoding: "utf8",
			maxBuffer: 64 * 1024 * 1024,
		});
	} catch {
		return [];
	}
	const mine = app ? new Set(tree(app.pid).map((p) => p.pid)) : new Set<number>();
	const rows: Helper[] = [];
	for (const line of text.split("\n")) {
		const match = /^\s*(\d+)\s+(\d+)\s+(.*ytimesy-browser-tools mcp.*)$/.exec(line);
		if (!match) continue;
		let home = "";
		try {
			const env = execFileSync("ps", ["eww", "-p", String(match[1])], { encoding: "utf8" });
			home = /BH_HOME=(\S+)/.exec(env)?.[1] ?? "";
		} catch {
			// gone
		}
		rows.push({ pid: Number(match[1]), ppid: Number(match[2]), home, underApp: mine.has(Number(match[1])) });
	}
	return rows;
}
/** Every process of the app's tree that is a bridge or helper by name. */
const seenHelpers = new Map<number, Helper>();
let maxConcurrent = 0;
const sampler = setInterval(() => {
	const now = helpers().filter((h) => h.underApp);
	maxConcurrent = Math.max(maxConcurrent, now.length);
	for (const row of now) seenHelpers.set(row.pid, { ...row, home: row.home || seenHelpers.get(row.pid)?.home || "" });
}, 200);

async function attach() {
	const target = await pageTarget(port, 90_000, (u) => u.startsWith(stack.origin));
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Network.enable");
	return c;
}
const lastAssistant = (c: Cdp) =>
	c.eval<string>(
		`(() => { const a = [...document.querySelectorAll('[data-role=assistant]')]; return a.length ? a[a.length-1].innerText : ''; })()`,
		false,
	);
const toolCards = (c: Cdp) =>
	c.eval<string[]>(
		`[...document.querySelectorAll('main *')].filter(e => e.children.length === 0 && /Opened|Filled|Clicked|Typed|Ran page script|Read the browser page|Waited|Took a browser screenshot|browser_|Started|builder/i.test(e.textContent || '')).map(e => e.textContent.trim().slice(0, 100)).slice(0, 40)`,
		false,
	);
/** The tool names a chat's stored items carry (read through the app's own bridge; names only, never content). */
async function toolNamesOf(c: Cdp, label: string) {
	const raw = await c.eval<string>(
		`(async () => { const id = location.pathname.split('/').pop(); try { return JSON.stringify(await window.ytimesyDesktop.chats.page({ chatId: id, turns: 20 })); } catch (e) { return 'ERR ' + String(e).slice(0, 120); } })()`,
	).catch((e) => String(e));
	writeFileSync(join(shots, `page-${label}.json`), raw);
	const names = [...raw.matchAll(/browser_[a-z_]+/g)].map((m) => m[0]);
	const counts: Record<string, number> = {};
	for (const n of names) counts[n] = (counts[n] ?? 0) + 1;
	return counts;
}
const finish = async (code: number) => {
	clearInterval(sampler);
	report.helpersSeen = [...seenHelpers.values()];
	report.maxConcurrentHelpers = maxConcurrent;
	report.helpersLeft = helpers();
	report.pageServerHits = hits;
	writeFileSync(join(shots, "report.json"), JSON.stringify(report, null, 2));
	console.log(JSON.stringify(report, null, 2));
	if (process.env.HARNESS_KEEP_APP !== "1") await app?.quit().catch(() => app?.kill());
	await delay(1500);
	const after = helpers().filter((h) => h.underApp);
	const left = app ? tree(app.pid).filter((p) => /ytimesy-browser-tools|cdp-bridge/.test(p.command)) : [];
	console.log(`after quit: helpers under app ${after.length}, any browser-tools process in app tree ${left.length}`);
	pageServer.close();
	process.exit(code);
};
setTimeout(() => {
	report.timedOut = true;
	void finish(2);
}, 900_000).unref();

try {
	if (stack.databaseUrl) {
		const db = new pg.Client({ connectionString: stack.databaseUrl });
		await db.connect();
		await db.query(`update project set y_enabled=${values.y === "on"}`);
		await db.end();
	}
	const profile = join(work, "profile");
	copyProfile(join(out, "profile-base"), profile);
	const file = join(profile, "local-chats.json");
	const saved = JSON.parse(readFileSync(file, "utf8"));
	saved.folders = folders;
	writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
	app = launch({
		profile,
		origin: stack.origin,
		port,
		home: homedir(),
		extraEnv: {
			YTIMESY_LOCAL_FIRST: "*",
			YTIMESY_AGENT_SESSIONS_HOME: join(work, "no-sessions"),
			YTIMESY_DEV_AUTO_RECOVERY_FILE: join(work, "recovery.txt"),
			YTIMESY_DEV_AUTO_CONFIRM: "1",
			YTIMESY_DEV_HIDE_WINDOW: "1",
		},
	});
	report.appPid = app.pid;
	const c = await attach();
	await waitFor(c, COMPOSER, 60_000);
	for (let i = 0; i < 120; i++) {
		const ready = await c
			.eval<boolean>(`window.ytimesyDesktop.chats.list().then(r => r.available)`)
			.catch(() => false);
		if (ready) break;
		await delay(500);
	}
	await delay(2500);
	await c.eval(
		`(() => { const b=[...document.querySelectorAll('button')].find(e=>e.textContent.trim()==='Continue'); if (b) b.click(); })()`,
		false,
	);
	await delay(8000);
	await waitFor(c, `window.ytimesyDesktop && window.ytimesyDesktop.local`, 60_000);
	const status = await c.eval<{ providers?: string[]; planModels?: Record<string, { id: string }[]> }>(
		`window.ytimesyDesktop.local.status()`,
	);
	report.providers = status.providers;
	report.planModels = Object.fromEntries(
		Object.entries(status.planModels ?? {}).map(([k, v]) => [k, v.map((m) => m.id)]),
	);
	report.autoLogins = readFileSync(join(profile, "auto-logins.json"), "utf8");

	const prompt = (path: string, text: string) =>
		`Open ${base}${path} in the browser and ${text} Use the browser tools.`;

	if (scenario === "greet") {
		report.model = await newChat(c, folders[0] as string);
		report.sent = await sendText(
			c,
			`Open ${base}/ in the browser, type Ada into the name box, click Submit and tell me the page's result text. Use the browser tools.`,
		);
		const t0 = Date.now();
		report.answered = await waitFor(c, `document.body.innerText.includes('code 3110')`, 300_000);
		report.seconds = Math.round((Date.now() - t0) / 1000);
		await delay(2000);
		report.assistantText = (await lastAssistant(c)).slice(0, 400);
		report.toolCards = await toolCards(c);
		report.timeline = (await c.eval<string>(`document.querySelector("main").innerText`, false)).replace(/\n+/g, " | ").slice(0, 1200);
		report.toolNames = await toolNamesOf(c, "greet");
		report.stillRunning = await c.eval<boolean>(`Boolean(document.querySelector('button[aria-label="Stop"]'))`, false);
		await shot(c, "turn-done");
		for (let i = 0; i < 40 && helpers().length > 0; i++) await delay(250);
		report.helpersAfterTurn = helpers().length;
		await finish(report.answered && hits.includes("Ada") ? 0 : 1);
	}

	if (scenario === "two") {
		// Chat A, then chat B at once: each reads a different marker.
		report.modelA = await newChat(c, folders[0] as string);
		report.sentA = await sendText(c, prompt("/a", "tell me the marker text in the big heading, exactly."));
		const tA = Date.now();
		await waitFor(c, `location.pathname.includes('/thread/')`, 20_000);
		report.urlA = await c.eval<string>("location.pathname", false);
		report.modelB = await newChat(c, folders[1] as string);
		report.sentB = await sendText(c, prompt("/b", "tell me the marker text in the big heading, exactly."));
		report.startGapMs = Date.now() - tA;
		await waitFor(c, `location.pathname.includes('/thread/') && location.pathname !== ${JSON.stringify(report.urlA)}`, 20_000);
		report.urlB = await c.eval<string>("location.pathname", false);
		// B is in view now; A was left running.
		report.answeredB = await waitFor(c, `document.body.innerText.includes('BRAVO-4242')`, 300_000);
		report.textB = (await lastAssistant(c)).slice(0, 300);
		report.toolNamesB = await toolNamesOf(c, "b");
		report.crossB = await c.eval<boolean>(`document.body.innerText.includes('ALPHA-7131')`, false);
		await shot(c, "chat-b");
		// Back to A.
		await c.eval(`(() => { const a=[...document.querySelectorAll('a[href]')].find(e => e.getAttribute('href') === ${JSON.stringify(report.urlA)}); if (a) { a.click(); return true } history.pushState({}, '', ${JSON.stringify(report.urlA)}); window.dispatchEvent(new PopStateEvent('popstate')); return false })()`, false);
		await delay(2500);
		report.answeredA = await waitFor(c, `document.body.innerText.includes('ALPHA-7131')`, 300_000);
		report.textA = (await lastAssistant(c)).slice(0, 300);
		report.toolNamesA = await toolNamesOf(c, "a");
		report.crossA = await c.eval<boolean>(`document.body.innerText.includes('BRAVO-4242')`, false);
		await shot(c, "chat-a");
		for (let i = 0; i < 40 && helpers().length > 0; i++) await delay(250);
		report.helpersAfterTurns = helpers().length;
		await finish(report.answeredA && report.answeredB ? 0 : 1);
	}

	if (scenario === "stop") {
		report.model = await newChat(c, folders[0] as string);
		report.sent = await sendText(c, prompt("/slow", "tell me its title."));
		const t0 = Date.now();
		for (let i = 0; i < 900 && !(hits.includes("slow") && helpers().length > 0); i++) await delay(200);
		report.slowRequested = hits.includes("slow");
		report.helpersBeforeStop = helpers().length;
		report.secondsToCall = Math.round((Date.now() - t0) / 1000);
		report.bannerSeen = await waitFor(c, `document.querySelector('.browser-banner[data-kind=agent] button')`, 20_000);
		await shot(c, "stop-before");
		report.stopClicked = await c.eval<boolean>(
			`(() => { const b = document.querySelector('.browser-banner[data-kind=agent] button'); if (!b) return false; b.click(); return true; })()`,
			false,
		);
		const stoppedAt = Date.now();
		for (let i = 0; i < 100 && helpers().length > 0; i++) await delay(100);
		report.helpersAfterStop = helpers().length;
		report.helperEndedMs = Date.now() - stoppedAt;
		await waitFor(c, `!document.querySelector('button[aria-label="Stop"]')`, 90_000);
		await delay(1500);
		await shot(c, "stop-after");
		report.followUpSent = await sendText(c, `Open ${base}/ in the browser and tell me its title. Use the browser tools.`);
		report.followUpAnswered = await waitFor(
			c,
			`!document.querySelector('button[aria-label="Stop"]') && [...document.querySelectorAll('[data-role=assistant]')].length >= 2`,
			180_000,
		);
		await delay(1500);
		report.assistantText = (await lastAssistant(c)).slice(0, 500);
		report.helpersDuringHold = helpers().length;
		report.timeline = (await c.eval<string>(`document.querySelector("main").innerText`, false)).replace(/\n+/g, " | ").slice(0, 900);
		report.toolCards = await toolCards(c);
		report.toolNames = await toolNamesOf(c, "stop");
		await shot(c, "takeover-after");
		await finish(0);
	}
	throw new Error(`unknown scenario ${scenario}`);
} catch (error) {
	report.error = String(error);
	await finish(1);
}
void readdirSync;
