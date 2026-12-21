// Fail-fast proof (qa-final): model URL dead / 429 / stack killed; time from Enter to a plain message.
// One list for this computer's chats, in the real desktop app (hidden window, throwaway profile,
// ports and database, a fixture HOME of fake coding sessions; never your real sessions):
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/local-list-proof.ts --out <dir> --shots <dir> [--port 19471]
//
// Needs stack.ts and `measure.ts --tests setup` in the same --out. Proves that a coding-agent
// session brought in by the import is an ordinary thread row and an ordinary chat: the row's
// icons (laptop, the model when the session named one, no terminal icon, no "Imported" wording),
// search finds it, opening it shows its history, Archive + Undo + reload keep it off or on the
// list, and its first message (scripted model) runs on this computer under the folder's project
// and leaves one chat in the list, the same chat. Page screenshots only (CDP
// Page.captureScreenshot); never the screen.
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
		port: { type: "string", default: "19471" },
		scenario: { type: "string", default: "dead" },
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

// ---- the fixture: sessions in two folders this computer has NOT allowed; one names no model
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
		) as { sessionId?: string; message?: { model?: string } }[];
		const id = `ff-${n}`;
		for (const record of records) {
			if (record.sessionId) record.sessionId = id;
			// The very first session does not say which model it used.
			if (n === 0 && record.message?.model) delete record.message.model;
		}
		const file = claudeFile(fixture.home, cwd, id);
		writeJsonl(file, records);
		setMtime(file, Date.now() - (n + 1) * 3 * 3_600_000);
		n++;
	}
}
const TOTAL = n;

const profile = join(out, "profile-failfast-proof");
copyProfile(join(out, "profile-base"), profile);
const file = join(profile, "local-chats.json");
const saved = JSON.parse(readFileSync(file, "utf8"));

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
async function snap(c: Cdp, name: string, clip?: boolean) {
	await c.send("Emulation.setDeviceMetricsOverride", {
		width: 1280,
		height: 900,
		deviceScaleFactor: 1,
		mobile: false,
	});
	await delay(400);
	const { data } = await c.send("Page.captureScreenshot", {
		format: "png",
		...(clip
			? { clip: { x: 0, y: 0, width: 420, height: 900, scale: 1 } }
			: {}),
	});
	writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
}
async function mouse(c: Cdp, selector: string, press: boolean) {
	const box = await c.eval<{ x: number; y: number } | null>(
		`(() => { const e = ${selector}; if (!e) return null; e.scrollIntoView({block:'center'}); const r = e.getBoundingClientRect(); return { x: r.x + Math.min(r.width / 2, 120), y: r.y + r.height / 2 }; })()`,
		false,
	);
	if (!box) return false;
	const types = press
		? ["mouseMoved", "mousePressed", "mouseReleased"]
		: ["mouseMoved"];
	for (const type of types)
		await c.send("Input.dispatchMouseEvent", {
			type,
			x: box.x,
			y: box.y,
			button: "left",
			clickCount: 1,
		});
	await delay(press ? 500 : 350);
	return true;
}
/** The left sidebar open (a screenshot's viewport override or Escape may have closed it). */
async function openSidebar(c: Cdp) {
	await c.eval(
		`(() => { if (document.documentElement.dataset.sidebar !== 'open') document.querySelector('.left-sidebar-toggle')?.click(); })()`,
		false,
	);
	await waitFor(c, `${THREADS}?.getClientRects().length`, 10_000);
	await delay(400);
}
const hover = (c: Cdp, selector: string) => mouse(c, selector, false);
const click = (c: Cdp, selector: string) => mouse(c, selector, true);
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
const ROW_FACTS = `[...${ROWS}].map(row => ({
	title: row.querySelector('.sidebar-chat-title')?.textContent ?? '',
	meta: [...row.querySelectorAll('.sidebar-chat-meta-icon')].map(i => i.getAttribute('data-meta')),
	laptopTitle: row.querySelector('.sidebar-chat-meta-icon[data-meta=computer]')?.getAttribute('title') ?? null,
	modelTitle: row.querySelector('.sidebar-chat-meta-icon[data-meta=model]')?.getAttribute('title') ?? null,
	terminalIcon: Boolean(row.querySelector('.lucide-square-terminal')),
}))`;
const LIST = `window.ytimesyDesktop.chats.list().then(r => r.chats)`;

import { startScriptedModel } from "./scripted-model";

const mk = (modelUrl: string) =>
	launch({
		profile,
		origin: stack.origin,
		port: Number(values.port),
		home: join(out, "home"),
		modelUrl,
		extraEnv: {
			YTIMESY_LOCAL_FIRST: "*",
			YTIMESY_DEV_AUTO_RECOVERY_FILE: join(out, "recovery.txt"),
			YTIMESY_DEV_AUTO_CONFIRM: "1",
			...(process.env.ADEMARK_SHOW ? {} : { YTIMESY_DEV_HIDE_WINDOW: "1" }),
			YTIMESY_AGENT_SESSIONS_HOME: fixture.home,
		},
	});
async function attach() {
	const target = await pageTarget(Number(values.port), 90_000);
	const cc = await Cdp.connect(target.webSocketDebuggerUrl);
	await cc.send("Network.enable");
	await cc.send("Runtime.enable");
	await cc.send("Page.enable");
	await cc.send("Fetch.enable", {
		patterns: [{ urlPattern: "*api/github/repositories*" }],
	});
	cc.on("Fetch.requestPaused", (p) => {
		void cc.send("Fetch.fulfillRequest", {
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
	await waitFor(cc, COMPOSER, 60_000);
	for (let i = 0; i < 120; i++) {
		const open = await cc
			.eval<boolean>(
				`window.ytimesyDesktop.chats.list().then(r => r.available)`,
			)
			.catch(() => false);
		if (open) break;
		await delay(500);
	}
	await delay(2500);
	return cc;
}

const sc = String(values.scenario);
const seen429 = 0;
const scripted = await startScriptedModel({
	decide: ({ index }) => {
		if (sc === "429-then-ok")
			return index <= 2 ? { status: 429 } : { text: "ok" };
		if (sc === "429-always") return { status: 429 };
		return { text: "ok" };
	},
});
const modelUrl =
	sc === "dead"
		? "http://127.0.0.1:59999/v1"
		: sc.startsWith("429")
			? scripted.url
			: stack.modelUrl;
console.log("scenario", sc, modelUrl);
const app = mk(modelUrl);
let c: Cdp | undefined;
try {
	c = await attach();
	if (sc === "stack-killed") {
		const pid = Number(readFileSync("/private/tmp/qa-final/stack.pid", "utf8"));
		process.kill(pid, "SIGTERM");
		await delay(4000);
		report.stackKilled = pid;
	}
	await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 4 | 8 });
	await waitFor(
		c,
		`document.querySelector('textarea[placeholder^="What would you like"]')`,
		30_000,
	);
	await c.eval(
		`document.querySelector('[data-kind=where-it-runs] button')?.click()`,
		false,
	);
	await waitFor(
		c,
		`[...document.querySelectorAll('[role=option]')].some(e=>e.textContent.includes('This computer'))`,
	);
	await c.eval(
		`[...document.querySelectorAll('[role=option]')].find(e=>e.textContent.includes('This computer'))?.click()`,
		false,
	);
	report.harnessSelect = await waitFor(
		c,
		`document.querySelector('#session-harness-select')`,
		15000,
	);
	if (!report.harnessSelect) {
		await snap(c, "stuck");
		console.log(
			await c.eval<string>(`document.body.innerText.slice(0,800)`, false),
		);
	}
	await c.eval(
		`document.querySelector('#session-harness-select').click()`,
		false,
	);
	for (
		let i = 0;
		i < 4 &&
		!(await waitFor(
			c,
			`document.querySelector('[data-local-source] [data-model-option]')`,
			8000,
		));
		i++
	) {
		await c.eval(
			`document.querySelector('#session-harness-select')?.click()`,
			false,
		);
		await delay(500);
		await c.eval(
			`document.querySelector('#session-harness-select')?.click()`,
			false,
		);
	}
	report.modelOption = await c.eval<string>(
		`document.querySelector('[data-local-source] [data-model-option]').textContent`,
		false,
	);
	await c.eval(
		`document.querySelector('[data-local-source] [data-model-option]').click()`,
		false,
	);
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	await delay(500);
	await c.eval(`${COMPOSER}.focus()`, false);
	await c.send("Input.insertText", { text: "reply with exactly: ok" });
	await delay(400);
	const t0 = Date.now();
	await press(c, { key: "Enter", code: "Enter", vk: 13 });
	const seen: { s: number; text: string }[] = [];
	let last = "";
	const maxS = Number(process.env.FF_MAX_S ?? 130);
	while ((Date.now() - t0) / 1000 < maxS) {
		const t = await c
			.eval<string>(
				`(document.querySelector('main')?.innerText ?? document.body.innerText).slice(-600)`,
				false,
			)
			.catch(() => "");
		if (t !== last) {
			seen.push({
				s: Math.round((Date.now() - t0) / 100) / 10,
				text: t.slice(-300),
			});
			last = t;
		}
		const stop = await c
			.eval<boolean>(
				`!document.querySelector('[aria-label="Stop"], button[aria-label^="Stop"]')`,
				false,
			)
			.catch(() => false);
		if (stop && Date.now() - t0 > 3000 && !/Working/.test(t)) break;
		await delay(250);
	}
	report.scenario = sc;
	report.endedAtS = (Date.now() - t0) / 1000;
	report.changes = seen;
	report.modelRequests = scripted.requests?.map((r: any) => ({
		at: (r.at - t0) / 1000,
		answered: r.answered,
	}));
	await snap(c, `ff-${sc}`, false);
	writeFileSync(
		join(shots, `report-${sc}.json`),
		JSON.stringify(report, null, 2),
	);
	console.log(JSON.stringify(report, null, 2));
} finally {
	try {
		await app.quit();
	} catch {}
	app.kill();
	await scripted.stop();
}
