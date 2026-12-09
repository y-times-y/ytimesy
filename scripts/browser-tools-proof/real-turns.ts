// Real models drive the built-in browser through the browser helper, in the real desktop app (hidden
// window, throwaway profile, own ports and database; real HOME so this Mac's `claude` and Codex logins
// are found; the agent-session import points at an empty folder). Tiny prompts, a handful of turns.
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/browser-tools-proof/real-turns.ts --out <stack dir> --route claude|codex [--port 9777]
//
// Needs stack.ts running in --out and `measure.ts --tests setup` run there once. A throwaway page on
// 127.0.0.1 (a form, a button, some text) records what the helper really did in it (the typed name and
// the click reach the page server), so the proof does not rest on what the model says. While the turn
// runs the proof samples the helper processes of the app (count, parent, private folder) and checks
// none is left after the turn. Page screenshots only (CDP), never the screen.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
	Cdp,
	copyProfile,
	type Launched,
	launch,
	pageTarget,
} from "../ademark/lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		route: { type: "string", default: "claude" },
		// "greet" (the form turn) or "stop" (Stop in the middle of a slow page, then a call while the person holds the page).
		scenario: { type: "string", default: "greet" },
		port: { type: "string", default: "9777" },
	},
});
if (!values.out) throw new Error("--out <stack dir> is required");
const out = resolve(values.out);
const route = values.route === "codex" ? "codex" : "claude";
const port = Number(values.port);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
};
const work = join(out, `real-turns-${route}`);
const shots = join(work, "shots");
rmSync(work, { recursive: true, force: true });
mkdirSync(shots, { recursive: true });
mkdirSync(join(work, "no-sessions"), { recursive: true });
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"]')`;
const report: Record<string, unknown> = { route };
let app: Launched | undefined;
let pageServer: http.Server | undefined;

// ---- the throwaway page: a form the helper really fills, a button it really clicks
const hits: string[] = [];
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Greeter</title></head>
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
pageServer = http.createServer((request, response) => {
	const url = new URL(request.url ?? "/", "http://x");
	if (url.pathname === "/slow") {
		hits.push("slow");
		const timer = setTimeout(() => {
			response.setHeader("content-type", "text/html");
			response.end("<title>Slow</title><h1>Slow page</h1>");
		}, 25_000);
		request.on("close", () => clearTimeout(timer));
		return;
	}
	if (url.pathname === "/submit") {
		const name = url.searchParams.get("name") ?? "";
		hits.push(name);
		response.setHeader("content-type", "text/plain");
		return response.end(
			`Greeting for ${name}: code ${name.length * 1031 + 17}`,
		);
	}
	response.setHeader("content-type", "text/html");
	response.end(PAGE);
});
await new Promise<void>((done) => pageServer?.listen(0, "127.0.0.1", done));
const base = `http://127.0.0.1:${(pageServer.address() as { port: number }).port}/`;
report.page = base;

// ---- helpers over the app's page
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
const wanted = route === "claude" ? "claude" : "gpt|codex|sol|luna|astra";
async function chooseModel(c: Cdp) {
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
	// The catalog may still be loading: look for this route's model for up to a minute.
	for (let i = 0; i < 12 && route === "codex"; i++) {
		if (
			await c.eval<boolean>(
				`[...document.querySelectorAll('[data-local-source] [data-model-option]')].some(e => !/claude/i.test(e.closest('[data-local-source]').getAttribute('data-local-source')))`,
				false,
			)
		)
			break;
		await delay(5000);
	}
	report.modelOptions = await c.eval<string[]>(
		`[...document.querySelectorAll('[data-local-source] [data-model-option]')].map(e => e.closest('[data-local-source]').getAttribute('data-local-source') + ' | ' + e.textContent.trim().slice(0, 60))`,
		false,
	);
	const picked = await c.eval<string>(
		`(() => { const re = new RegExp(${JSON.stringify(wanted)}, 'i'); const claudeCode = ${route === "claude"}; const all = [...document.querySelectorAll('[data-local-source] [data-model-option]')]; const source = (e) => e.closest('[data-local-source]').getAttribute('data-local-source') + ' ' + e.textContent; const o = all.find(e => re.test(source(e)) && (!claudeCode || /code/i.test(source(e)))) || all.find(e => re.test(source(e))); if (!o) return ''; o.click(); return source(o).trim().slice(0, 80); })()`,
		false,
	);
	report.modelPicked = picked;
	await waitFor(c, `document.querySelector('[data-kind=local-folder]')`);
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	return Boolean(picked);
}

// ---- the app's helper processes, sampled from outside
type Helper = { pid: number; ppid: number; home: string };
function helpers(): Helper[] {
	let text = "";
	try {
		text = execFileSync("ps", ["-axo", "pid=,ppid=,command="], {
			encoding: "utf8",
		});
	} catch {
		return [];
	}
	const rows: Helper[] = [];
	for (const line of text.split("\n")) {
		const match = /^\s*(\d+)\s+(\d+)\s+(.*ytimesy-browser-tools mcp.*)$/.exec(
			line,
		);
		if (!match) continue;
		let home = "";
		try {
			const env = execFileSync("ps", ["eww", "-p", String(match[1])], {
				encoding: "utf8",
			});
			home = /BH_HOME=(\S+)/.exec(env)?.[1] ?? "";
		} catch {
			// gone
		}
		rows.push({ pid: Number(match[1]), ppid: Number(match[2]), home });
	}
	return rows;
}
const seenHelpers = new Map<number, Helper>();
const sampler = setInterval(() => {
	for (const row of helpers()) seenHelpers.set(row.pid, row);
}, 250);

async function attach() {
	const target = await pageTarget(port, 90_000, (u) =>
		u.startsWith(stack.origin),
	);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Network.enable");
	return c;
}

const finish = async (code: number) => {
	clearInterval(sampler);
	report.helpersSeen = [...seenHelpers.values()];
	report.helpersLeft = helpers();
	writeFileSync(join(shots, "report.json"), JSON.stringify(report, null, 2));
	console.log(JSON.stringify(report, null, 2));
	await app?.quit().catch(() => app?.kill());
	report.helpersAfterQuit = helpers().length;
	console.log(`helpers after the app quit: ${report.helpersAfterQuit}`);
	pageServer?.close();
	process.exit(code);
};
setTimeout(() => {
	report.timedOut = true;
	void finish(2);
}, 600_000).unref();

try {
	const profile = join(work, "profile");
	copyProfile(join(out, "profile-base"), profile);
	app = launch({
		profile,
		origin: stack.origin,
		port,
		// The real HOME: this Mac's logins are found there.
		home: homedir(),
		extraEnv: {
			YTIMESY_LOCAL_FIRST: "*",
			YTIMESY_AGENT_SESSIONS_HOME: join(work, "no-sessions"),
			YTIMESY_DEV_AUTO_RECOVERY_FILE: join(work, "recovery.txt"),
			YTIMESY_DEV_AUTO_CONFIRM: "1",
			YTIMESY_DEV_HIDE_WINDOW: "1",
		},
	});
	const c = await attach();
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
	const status = await c.eval<{
		providers?: string[];
		claudeCode?: string | null;
	}>(`window.ytimesyDesktop.local.status()`);
	if (route === "codex")
		report.useLogin = JSON.stringify(
			await c.eval(`window.ytimesyDesktop.local.useLogin('codex-cli')`, false),
		).slice(0, 200);
	report.providers = status.providers;
	report.claudeCode = status.claudeCode ?? null;

	// The new-chat shortcut is ignored until the page has settled: press it until the picker shows.
	for (let attempt = 0; attempt < 10; attempt++) {
		await delay(2000);
		await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
		if (
			await waitFor(
				c,
				`document.querySelector('[data-kind=where-it-runs]')`,
				4000,
			)
		)
			break;
	}
	await shot(c, "before-picker");
	report.picked = await chooseModel(c);
	if (!report.picked) throw new Error("no model option for this route");
	const stopScenario = values.scenario === "stop";
	const prompt = stopScenario
		? `Open ${base}slow in the browser and tell me its title. Use the browser tools.`
		: `Open ${base} in the browser, type Ada into the name box, click Submit and tell me the page's result text. Use the browser tools.`;
	report.sent = await sendText(c, prompt);
	const t0 = Date.now();
	if (stopScenario) {
		// The call is in flight once the page server has the request and a helper is running.
		for (
			let i = 0;
			i < 600 && !(hits.includes("slow") && helpers().length > 0);
			i++
		)
			await delay(200);
		report.helpersBeforeStop = helpers().length;
		report.slowRequested = hits.includes("slow");
		await waitFor(
			c,
			`document.querySelector('.browser-banner[data-kind=agent] button')`,
			20_000,
		);
		await shot(c, "stop-before");
		report.stopClicked = await c.eval<boolean>(
			`(() => { const b = document.querySelector('.browser-banner[data-kind=agent] button'); if (!b) return false; b.click(); return true; })()`,
			false,
		);
		const stoppedAt = Date.now();
		for (let i = 0; i < 100 && helpers().length > 0; i++) await delay(100);
		report.helpersAfterStop = helpers().length;
		report.helperEndedMs = Date.now() - stoppedAt;
		await waitFor(
			c,
			`!document.querySelector('button[aria-label="Stop"]')`,
			60_000,
		);
		await delay(1500);
		await shot(c, "stop-after");
		// The person still holds the page: the next call must fail with the plain message.
		report.followUpSent = await sendText(
			c,
			`Open ${base} in the browser and tell me its title. Use the browser tools.`,
		);
		report.followUpAnswered = await waitFor(
			c,
			`!document.querySelector('button[aria-label="Stop"]') && [...document.querySelectorAll('[data-role=assistant]')].length >= 2`,
			120_000,
		);
		await delay(1500);
		report.assistantText = (
			await c.eval<string>(
				`(() => { const a = [...document.querySelectorAll('[data-role=assistant]')]; return a.length ? a[a.length-1].innerText : ''; })()`,
				false,
			)
		).slice(0, 500);
		report.helpersDuringHold = helpers().length;
		report.pageServerHits = hits;
		await shot(c, "takeover-after");
		await finish(0);
	}
	report.answered = await waitFor(
		c,
		`document.body.innerText.includes('code 3110')`,
		240_000,
	);
	report.seconds = Math.round((Date.now() - t0) / 1000);
	await delay(1500);
	report.pageServerHits = hits;
	report.assistantText = (
		await c.eval<string>(
			`(() => { const a = [...document.querySelectorAll('[data-role=assistant]')]; return a.length ? a[a.length-1].innerText : ''; })()`,
			false,
		)
	).slice(0, 400);
	report.toolCards = await c.eval<string[]>(
		`[...document.querySelectorAll('main *')].filter(e => e.children.length === 0 && /Opened|Filled|Clicked|Typed|Ran page script|Read the browser page|Waited|Took a browser screenshot|browser_/.test(e.textContent || '')).map(e => e.textContent.trim().slice(0, 100)).slice(0, 30)`,
		false,
	);
	report.stillRunning = await c.eval<boolean>(
		`Boolean(document.querySelector('button[aria-label="Stop"]'))`,
		false,
	);
	await shot(c, "turn-done");
	// The turn is over: the helper ends with it.
	for (let i = 0; i < 40 && helpers().length > 0; i++) await delay(250);
	report.helpersAfterTurn = helpers().length;
	await finish(report.answered && hits.includes("Ada") ? 0 : 1);
} catch (error) {
	report.error = String(error);
	await finish(1);
}
void Cdp;
