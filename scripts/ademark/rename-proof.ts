// Rename proof (qa-final): pencil + double-click rename on local and imported chats, scripted model, hidden window.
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
		const id = `ren-${n}`;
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

const profile = join(out, "profile-rename-proof");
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

const SB = `document.querySelector('.project-sidebar')`;
const rowOf = (title: string) =>
	`[...${ROWS}].find(r => r.querySelector('.sidebar-chat-title')?.textContent === ${JSON.stringify(title)})`;
const titles = () =>
	c?.eval<string[]>(
		`[...${ROWS}].map(e => e.querySelector('.sidebar-chat-title')?.textContent ?? '')`,
		false,
	) as Promise<string[]>;
const mk = () =>
	launch({
		profile,
		origin: stack.origin,
		port: Number(values.port),
		home: join(out, "home"),
		modelUrl: stack.modelUrl,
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
/** Pencil click on a row, then the input. */
async function startPencil(title: string) {
	await openSidebar(c as Cdp);
	await hover(c as Cdp, rowOf(title));
	return click(
		c as Cdp,
		`(${rowOf(title)})?.querySelector('.sidebar-chat-rename')`,
	);
}
async function startDbl(title: string) {
	await openSidebar(c as Cdp);
	const box = await c?.eval<{ x: number; y: number } | null>(
		`(() => { const e = (${rowOf(title)})?.querySelector('button.sidebar-chat .sidebar-chat-title') ?? (${rowOf(title)})?.querySelector('.sidebar-chat-title'); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
		false,
	);
	if (!box) return false;
	for (const [type, cc] of [
		["mouseMoved", 0],
		["mousePressed", 1],
		["mouseReleased", 1],
		["mousePressed", 2],
		["mouseReleased", 2],
	] as const)
		await c?.send("Input.dispatchMouseEvent", {
			type,
			x: box.x,
			y: box.y,
			button: "left",
			clickCount: cc || 1,
		});
	await delay(500);
	return true;
}
const INPUT = `document.querySelector('.sidebar-chat-row input')`;
async function typeAll(text: string) {
	await c?.eval(`${INPUT}?.select()`, false);
	await press(c as Cdp, { key: "Backspace", code: "Backspace", vk: 8 });
	if (text) await c?.send("Input.insertText", { text });
	await delay(200);
}
const enter = () => press(c as Cdp, { key: "Enter", code: "Enter", vk: 13 });
const esc = () => press(c as Cdp, { key: "Escape", code: "Escape", vk: 27 });
const inputOpen = () =>
	c?.eval<boolean>(`Boolean(${INPUT})`, false) as Promise<boolean>;

async function group() {
	await c?.eval(
		`document.querySelector('.sidebar-view-trigger')?.click()`,
		false,
	);
	await waitFor(c as Cdp, `document.querySelector('.sidebar-view-menu')`);
	await c?.eval(
		`(() => { const s = [...document.querySelectorAll('.sidebar-view-section')].find(e => e.querySelector('.sidebar-view-heading')?.textContent === 'Group by'); [...s.querySelectorAll('button')].find(e => e.textContent.trim() === 'Project')?.click(); })()`,
		false,
	);
	await press(c as Cdp, { key: "Escape", code: "Escape", vk: 27 });
	await delay(800);
}
let app = mk();
let c: Cdp | undefined;
try {
	c = await attach();
	await c.eval(`window.ytimesyDesktop.local.agentSessions.importStart()`);
	const started = Date.now();
	for (;;) {
		const st = await c.eval<{
			phase: string;
			imported: number;
			loading: number;
		}>(`window.ytimesyDesktop.local.agentSessions.importStatus()`);
		if (st.phase !== "running" && st.imported >= TOTAL && st.loading === 0)
			break;
		if (Date.now() - started > 240_000) throw new Error("import too slow");
		await delay(800);
	}
	// A native local chat: scripted model, first message.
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
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	await delay(500);
	const first = "Native chat for rename";
	await c.eval(`${COMPOSER}.focus()`, false);
	await c.send("Input.insertText", { text: first });
	for (let i = 0; i < 3; i++) {
		await delay(400);
		await press(c, { key: "Enter", code: "Enter", vk: 13 });
		if (
			await waitFor(
				c,
				`document.body.innerText.includes(${JSON.stringify(ANSWER)})`,
				30_000,
			)
		)
			break;
	}
	report.answerShown = await waitFor(
		c,
		`document.body.innerText.includes(${JSON.stringify(ANSWER)})`,
		5000,
	);
	await delay(4000);
	await openSidebar(c);
	await group();
	report.titles0 = await titles();
	const native = (
		await c.eval<{ id: string; title: string | null; imported?: boolean }[]>(
			LIST,
		)
	).filter((x) => !x.imported);
	report.nativeChats = native.map((x) => x.title);
	const nativeTitle = native[0]?.title ?? "";
	await snap(c, "01-before", true);

	// pencil -> input open, type, Enter saves
	report.pencilOpens = await startPencil(nativeTitle);
	report.inputAfterPencil = await inputOpen();
	report.prefilled = await c.eval<string>(`${INPUT}?.value ?? null`, false);
	await typeAll("Renamed by pencil");
	await snap(c, "02-editing", true);
	await enter();
	await delay(800);
	report.afterEnter = { open: await inputOpen(), titles: await titles() };

	// Escape cancels
	await startPencil("Renamed by pencil");
	await typeAll("Should not stick");
	await esc();
	await delay(600);
	report.afterEscape = { open: await inputOpen(), titles: await titles() };

	// empty keeps the old title
	await startPencil("Renamed by pencil");
	await typeAll("");
	await enter();
	await delay(800);
	report.afterEmpty = { open: await inputOpen(), titles: await titles() };

	// double-click
	report.dblStart = await startDbl("Renamed by pencil");
	report.inputAfterDbl = await inputOpen();
	await typeAll("Renamed by double click");
	await enter();
	await delay(800);
	report.afterDbl = await titles();
	await snap(c, "03-after-dbl", true);

	// imported chat renamed
	const imp = "shop-app task 2";
	report.impPencil = await startPencil(imp);
	await typeAll("Imported renamed");
	await enter();
	await delay(1000);
	report.afterImp = await titles();
	await c.send("Page.reload");
	await delay(5000);
	await waitFor(c, THREADS, 40_000);
	await delay(3000);
	report.afterReload = await titles();
	await snap(c, "04-after-reload", true);
	report.store = (await c.eval<{ title: string | null }[]>(LIST)).map(
		(x) => x.title,
	);

	// relaunch
	await app.quit();
	await delay(2000);
	app = mk();
	c = await attach();
	await openSidebar(c);
	await waitFor(c, `${ROWS}.length >= 5`, 60_000);
	await delay(3000);
	report.afterRelaunch = await titles();
	await snap(c, "05-after-relaunch", true);
	writeFileSync(join(shots, "report.json"), JSON.stringify(report, null, 2));
	console.log(JSON.stringify(report, null, 2));
} finally {
	try {
		await app.quit();
	} catch {}
	app.kill();
}
