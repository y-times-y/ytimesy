// Page screenshots of the coding-session import UI in the real desktop app
// (hidden window, fixture HOME of fake sessions, throwaway profile and database).
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/session-import-ui-shots.ts --out <dir> \
//     --label today|new [--fixture two|all] [--off] [--port 48980] [--shots <dir>]
//
// Needs stack.ts and `measure.ts --tests setup` in the same --out. Today's UI
// (label today) is the composer entry only; the new one (label new) adds the
// setup step and Settings > Import. CDP Page.captureScreenshot only; never the
// screen. No model is called.
import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import { createAgentFixtureHome } from "../../src/local-sessions/test-fixture-home";
import {
	claude21Records,
	claudeFile,
	codexItemModeRecords,
	setMtime,
	writeJsonl,
} from "../../src/local-sessions/test-fixtures";
import { Cdp, copyProfile, launch, pageTarget } from "./lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		label: { type: "string", default: "new" },
		fixture: { type: "string", default: "two" },
		off: { type: "boolean", default: false },
		// The bulk import proof: how many fake sessions, then Import, typing lag and memory.
		bulk: { type: "boolean", default: false },
		// The "Sessions detected" modal proof: states, keyboard, dark and light, narrow.
		modal: { type: "boolean", default: false },
		claude: { type: "string", default: "31" },
		codex: { type: "string", default: "119" },
		port: { type: "string", default: "48980" },
		shots: { type: "string" },
		sizes: { type: "string", default: "1440x900,900x700" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	modelUrl: string;
	databaseUrl: string;
};
const shots = resolve(values.shots ?? join(out, "shots"));
mkdirSync(shots, { recursive: true });
const SIZES = (values.sizes ?? "").split(",").map((size) => {
	const [width, height] = size.split("x").map(Number);
	return { width: width as number, height: height as number };
});
const prefix = values.modal
	? "modal"
	: values.bulk
		? "bulk"
		: `${values.label}${values.off ? "-off" : ""}${values.fixture === "all" ? "-all" : ""}`;
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"]')`;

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
async function snap(c: Cdp, name: string) {
	for (const size of SIZES) {
		await c.send("Emulation.setDeviceMetricsOverride", {
			...size,
			deviceScaleFactor: 1,
			mobile: false,
		});
		await delay(450);
		const { data } = await c.send("Page.captureScreenshot", {
			format: "png",
		});
		writeFileSync(
			join(shots, `${prefix}-${name}-${size.width}.png`),
			Buffer.from(data, "base64"),
		);
	}
	await c.send("Emulation.setDeviceMetricsOverride", {
		...(SIZES[0] as { width: number; height: number }),
		deviceScaleFactor: 1,
		mobile: false,
	});
}
async function clickText(c: Cdp, selector: string, needle: string) {
	return c.eval<boolean>(
		`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => (e.textContent||'').trim().includes(${JSON.stringify(needle)})); if (!el) return false; el.click(); return true; })()`,
		false,
	);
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
	await clickText(c, "[role=option]", "This computer");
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
	await delay(200);
}

// ---- the bulk import proof
function rssOf(pid: number) {
	const rows = execFileSync("ps", ["-Ao", "pid=,ppid=,rss="], {
		encoding: "utf8",
	})
		.split("\n")
		.map((line) => line.trim().split(/\s+/).map(Number))
		.filter((row) => row.length === 3 && row.every(Number.isFinite)) as [
		number,
		number,
		number,
	][];
	const tree = new Set([pid]);
	for (let grew = true; grew; ) {
		grew = false;
		for (const [child, parent] of rows)
			if (tree.has(parent) && !tree.has(child)) {
				tree.add(child);
				grew = true;
			}
	}
	return Math.round(
		rows
			.filter(([id]) => tree.has(id))
			.reduce((sum, [, , rss]) => sum + rss, 0) / 1024,
	);
}
const p95 = (values: number[]) =>
	[...values].sort((a, b) => a - b)[Math.floor(values.length * 0.95)] ?? 0;
async function typingLag(c: Cdp, count: number) {
	await c.eval(`${COMPOSER}?.focus()`, false);
	// Warm up: the first keystrokes load lazy code.
	for (let i = 0; i < 6; i++) await c.send("Input.insertText", { text: "a" });
	await delay(300);
	const lags: number[] = [];
	for (let i = 0; i < count; i++) {
		const started = performance.now();
		await c.send("Input.insertText", { text: "a" });
		// A hidden window throttles animation frames: the renderer's answer to the
		// key (its handlers, React included, have run) is the measure.
		lags.push(performance.now() - started);
		await delay(60);
	}
	await c.eval(
		`(() => { const t = ${COMPOSER}; if (t) { const s = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; s.call(t, ''); t.dispatchEvent(new Event('input', { bubbles: true })); } })()`,
		false,
	);
	return lags;
}
async function runBulk(c: Cdp, pid: number) {
	const out: Record<string, unknown> = {};
	await waitFor(
		c,
		`document.body.innerText.includes('sessions found')`,
		40_000,
	);
	out.cardHeading = await c.eval<string>(
		`document.querySelector('.session-import-heading')?.textContent`,
		false,
	);
	out.cardSplit = await c.eval<string>(
		`document.querySelector('.session-import-card .session-import-line')?.textContent`,
		false,
	);
	await snap(c, "01-card");
	const idle = await typingLag(c, 40);
	out.rssBeforeMb = rssOf(pid);
	out.typingIdleP95Ms = Math.round(p95(idle));
	out.typingIdleMedianMs = Math.round(
		[...idle].sort((a, b) => a - b)[Math.floor(idle.length / 2)] ?? 0,
	);
	await clickText(c, ".session-import-primary", "Import");
	await waitFor(c, `document.body.innerText.includes('Importing ')`, 20_000);
	await delay(1500);
	await snap(c, "02-importing");
	const during: number[] = [];
	let peak = 0;
	const t0 = Date.now();
	while (
		Date.now() - t0 < 600_000 &&
		(await c.eval<boolean>(
			`Boolean(document.querySelector('.session-import-card[data-state=importing]'))`,
			false,
		))
	) {
		during.push(...(await typingLag(c, 10)));
		peak = Math.max(peak, rssOf(pid));
	}
	out.importSeconds = Math.round((Date.now() - t0) / 1000);
	out.typingDuringP95Ms = Math.round(p95(during));
	out.typingDuringMaxMs = Math.round(Math.max(0, ...during));
	out.typingSamples = during.length;
	out.rssPeakMb = peak;
	await delay(5000);
	out.rssAfterMb = rssOf(pid);
	out.cardAfter = await c.eval<string>(
		`document.querySelector('.session-import-card')?.innerText ?? ''`,
		false,
	);
	await snap(c, "03-done");
	const list = await c.eval<{
		chats: {
			id: string;
			folder?: string;
			updatedAt: number;
			imported?: { from: string; originalUpdatedAt: number };
		}[];
	}>("window.ytimesyDesktop.chats.list()");
	const imported = list.chats.filter((chat) => chat.imported);
	out.importedChats = imported.length;
	out.importedFolders = new Set(imported.map((chat) => chat.folder)).size;
	// The server holds no session from the import: its chat count is what the seed made.
	const db2 = new pg.Client({ connectionString: stack.databaseUrl });
	await db2.connect();
	out.serverChatRows = Number(
		(await db2.query("select count(*)::int as n from agent_session")).rows[0].n,
	);
	await db2.end();
	// The sidebar section.
	await c.eval(
		`(() => { const b = [...document.querySelectorAll('button')].find(e => /sidebar/i.test(e.getAttribute('aria-label') ?? '')); b?.click(); })()`,
		false,
	);
	out.sidebarSection = await waitFor(
		c,
		`document.querySelector('.imported-sessions')`,
		15_000,
	);
	await delay(800);
	// 4 = the imported section follows the real threads in the page.
	out.importedAfterThreads = await c.eval<number>(
		`document.querySelector('.sidebar-y-sections')?.compareDocumentPosition(document.querySelector('.imported-sessions')) ?? -1`,
		false,
	);
	await snap(c, "04-sidebar");
	out.sidebarGroups = await c.eval<string[]>(
		`[...document.querySelectorAll('.imported-group-head')].map(e => e.textContent)`,
		false,
	);
	// Opening an imported chat.
	await c.eval(
		`(() => { const h = document.querySelector('.imported-group-head[aria-expanded=false]'); h?.click(); })()`,
		false,
	);
	await delay(400);
	out.openedRow = await clickText(c, ".imported-row", "Imported from");
	await delay(4000);
	await snap(c, "05-open-imported");
	out.openedText = await c.eval<string>(
		"document.body.innerText.slice(0, 400)",
		false,
	);
	// Settings > Import after the run: the same card with the live counts.
	await c.send("Page.navigate", { url: `${stack.origin}/?settings=import` });
	await waitFor(c, `document.querySelector('.settings-panel')`, 40_000);
	await waitFor(c, `document.querySelector('.session-import-card')`, 20_000);
	await delay(1500);
	await snap(c, "06-settings");
	return out;
}

// ---- the "Sessions detected" modal proof
const DIALOG = `document.querySelector('[role=dialog]')`;
async function setTheme(c: Cdp, theme: "dark" | "light") {
	await c.eval(
		`document.documentElement.classList.${theme === "dark" ? "add" : "remove"}('dark')`,
		false,
	);
	await delay(250);
}
async function runModal(c: Cdp) {
	const out: Record<string, unknown> = {};
	const shown = await waitFor(
		c,
		`${DIALOG}?.textContent.includes('Sessions detected')`,
		40_000,
	);
	out.modalShown = shown;
	if (!shown) {
		await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
		await waitFor(c, `document.querySelector('[data-kind=where-it-runs]')`);
		await chooseLocal(c);
		out.modalShownAfterNewChat = await waitFor(c, `${DIALOG}`, 30_000);
	}
	await delay(600);
	out.aria = await c.eval(
		`(() => { const d = ${DIALOG}; if (!d) return null; const t = document.getElementById(d.getAttribute('aria-labelledby') || ''); const s = document.getElementById(d.getAttribute('aria-describedby') || ''); return { role: d.getAttribute('role'), title: t?.textContent, desc: s?.textContent }; })()`,
		false,
	);
	out.rows = await c.eval(
		`[...document.querySelectorAll('[role=dialog] .sic-row')].map(r => r.querySelector('.sic-name').textContent + ' ' + r.querySelector('.sic-count').textContent + ' svg=' + Math.round(r.querySelector('svg').getBoundingClientRect().width))`,
		false,
	);
	out.total = await c.eval(
		`${DIALOG}?.querySelector('.sic-total')?.textContent`,
		false,
	);
	out.focusedAtOpen = await c.eval(
		`document.activeElement?.textContent + ' primary=' + document.activeElement?.hasAttribute('data-primary')`,
		false,
	);
	out.buttonColors = await c.eval(
		`(() => { const b = document.querySelector('[data-primary]'); const cs = getComputedStyle(b); return { bg: cs.backgroundColor, color: cs.color }; })()`,
		false,
	);
	// Focus trap: Tab many times, focus never leaves the dialog.
	let leaked = 0;
	for (let i = 0; i < 12; i++) {
		await press(c, {
			key: "Tab",
			code: "Tab",
			vk: 9,
			modifiers: i % 2 ? 8 : 0,
		});
		const inside = await c.eval<boolean>(
			`Boolean(${DIALOG}?.contains(document.activeElement))`,
			false,
		);
		if (!inside) leaked++;
	}
	out.focusLeaks = leaked;
	await c.eval(`document.querySelector('[data-primary]').focus()`, false);
	for (const theme of ["dark", "light"] as const) {
		await setTheme(c, theme);
		await snap(c, `01-found-${theme}`);
	}
	await setTheme(c, "dark");
	// Choose sessions steps aside for the per-session dialog, and comes back.
	await clickText(c, "button", "Choose sessions");
	out.choosing = await waitFor(
		c,
		`document.querySelector('.agent-sessions-row')`,
	);
	out.modalHiddenWhileChoosing = !(await c.eval<boolean>(
		`Boolean(document.querySelector('.sic'))`,
		false,
	));
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	out.modalBackAfterChoose = await waitFor(
		c,
		`document.querySelector('.sic')`,
		10_000,
	);
	await delay(400);
	// Esc is Skip.
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	await delay(500);
	out.escClosed = !(await c.eval<boolean>(
		`Boolean(document.querySelector('.sic'))`,
		false,
	));
	// Bring the modal back (clear the saved Skip), then Import.
	await c.eval(
		`Object.keys(localStorage).filter(k => k.startsWith('ytimesy.setup.')).forEach(k => localStorage.removeItem(k))`,
		false,
	);
	await c.send("Page.navigate", { url: `${stack.origin}/` });
	await waitFor(
		c,
		`${DIALOG}?.textContent.includes('Sessions detected')`,
		40_000,
	);
	await delay(500);
	await clickText(c, "[data-primary]", "Import");
	await waitFor(c, `document.body.innerText.includes('Importing ')`, 20_000);
	await delay(400);
	for (const theme of ["dark", "light"] as const) {
		await setTheme(c, theme);
		await snap(c, `02-importing-${theme}`);
	}
	await setTheme(c, "dark");
	out.importingText = await c.eval(`${DIALOG}?.innerText`, false);
	await waitFor(c, `!document.querySelector('.sic')`, 300_000);
	await delay(1500);
	const list = await c.eval<{ chats: { imported?: unknown }[] }>(
		"window.ytimesyDesktop.chats.list()",
	);
	out.importedChats = list.chats.filter((chat) => chat.imported).length;
	// Settings > Import: the same body as a panel, after the run.
	await c.send("Page.navigate", { url: `${stack.origin}/?settings=import` });
	await waitFor(c, `document.querySelector('.settings-panel')`, 40_000);
	await waitFor(c, `document.querySelector('.sic-panel')`, 20_000);
	await delay(1200);
	out.settingsDone = await c.eval(
		`document.querySelector('.sic-panel')?.innerText`,
		false,
	);
	for (const theme of ["dark", "light"] as const) {
		await setTheme(c, theme);
		await snap(c, `03-settings-${theme}`);
	}
	return out;
}

// ---- the fixture HOME: two busy agents (or all seven), many sessions
const fixture = createAgentFixtureHome();
const base = join(fixture.home, "..");
const TITLES = [
	"Add rate limiting to the API",
	"Fix the flaky checkout test",
	"Move settings to the new store",
	"Why does the build take 4 minutes",
	"Write the migration for invoices",
	"Refactor the auth middleware",
	"Upgrade to the new router",
	"Debug the websocket reconnect",
];
const FOLDERS = [
	"widgets-api",
	"web-app",
	"billing",
	"docs-site",
	"mobile",
	"infra",
];
const folderPaths = FOLDERS.map((name) => {
	const dir = join(base, "code", name);
	mkdirSync(dir, { recursive: true });
	return dir;
});
function bulkClaude(count: number) {
	for (let i = 0; i < count; i++) {
		const cwd = folderPaths[i % folderPaths.length] as string;
		const title = `${TITLES[i % TITLES.length]}${i >= TITLES.length ? ` (${Math.floor(i / TITLES.length) + 1})` : ""}`;
		const records = JSON.parse(
			JSON.stringify(claude21Records(cwd))
				.replaceAll("fix the parser please", title)
				.replaceAll("Parser fix", title),
		) as { sessionId?: string }[];
		for (const record of records)
			if (record.sessionId) record.sessionId = `bulk-${i}`;
		const file = claudeFile(fixture.home, cwd, `bulk-${i}`);
		writeJsonl(file, records);
		setMtime(file, Date.now() - (i + 1) * 5 * 3_600_000);
	}
}
function bulkCodex(count: number) {
	for (let i = 0; i < count; i++) {
		const cwd = folderPaths[i % folderPaths.length] as string;
		const title = TITLES[(i + 3) % TITLES.length] as string;
		const records = JSON.parse(
			JSON.stringify(codexItemModeRecords(cwd)).replaceAll(
				"install and test",
				title,
			),
		) as { payload?: { id?: string } }[];
		for (const record of records)
			if (record.payload?.id === "01a0-item")
				record.payload.id = `01a0-bulk-${i}`;
		const day = String(1 + (i % 27)).padStart(2, "0");
		const file = join(
			fixture.home,
			".codex",
			"sessions",
			"2026",
			"11",
			day,
			`rollout-2026-11-${day}T00-00-${String(i).padStart(2, "0")}-bulk${i}.jsonl`,
		);
		writeJsonl(file, records);
		setMtime(file, Date.now() - (i + 1) * 3 * 3_600_000);
	}
}
bulkClaude(Number(values.claude));
bulkCodex(Number(values.codex));
if (values.fixture !== "all")
	for (const entry of readdirSync(fixture.home))
		if (![".claude", ".codex"].includes(entry))
			rmSync(join(fixture.home, entry), { recursive: true, force: true });

// the profile: the base one plus the fixture repo as an allowed folder
const profile = join(out, `profile-${prefix}`);
copyProfile(join(out, "profile-base"), profile);
const file = join(profile, "local-chats.json");
const saved = JSON.parse(readFileSync(file, "utf8"));
saved.folders = [
	...new Set([...(saved.folders ?? []), fixture.repo, ...folderPaths]),
];
writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });

// the account: GitHub connected (one row), the model already ready (the seeded plan)
const db = new pg.Client({ connectionString: stack.databaseUrl });
await db.connect();
const signedIn = (
	await db.query<{ userId: string }>(
		'select "userId" from auth_session order by "updatedAt" desc limit 1',
	)
).rows[0];
if (signedIn)
	await db.query(
		"insert into github_connection(user_id, github_user_id, encrypted_credentials) values($1,'1','x') on conflict do nothing",
		[signedIn.userId],
	);
await db.end();

const port = Number(values.port);
const app = launch({
	profile,
	origin: stack.origin,
	port,
	home: join(out, "home"),
	modelUrl: stack.modelUrl,
	extraEnv: {
		...(values.off ? {} : { YTIMESY_LOCAL_FIRST: "*" }),
		YTIMESY_DEV_AUTO_RECOVERY_FILE: join(out, "recovery.txt"),
		YTIMESY_DEV_AUTO_CONFIRM: "1",
		YTIMESY_DEV_HIDE_WINDOW: "1",
		YTIMESY_AGENT_SESSIONS_HOME: fixture.home,
	},
});
const notes: Record<string, unknown> = {};
try {
	const target = await pageTarget(port, 90_000);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Network.enable");
	await c.send("Runtime.enable");
	await c.send("Page.enable");
	// The app reaches no real GitHub: the repository list is answered here.
	await c.send("Fetch.enable", {
		patterns: [{ urlPattern: "*api/github/repositories*" }],
	});
	c.on("Fetch.requestPaused", (p) => {
		void c.send("Fetch.fulfillRequest", {
			requestId: p.requestId,
			responseCode: 200,
			responseHeaders: [{ name: "content-type", value: "application/json" }],
			body: Buffer.from(
				JSON.stringify({
					repositories: [
						{
							installationId: 1,
							repositoryId: 1,
							fullName: "acme/widgets",
							defaultBranch: "main",
						},
					],
					installationUrl: "https://github.com/apps/ytimesy/installations/new",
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

	if (values.modal) {
		const modalNotes = await runModal(c);
		Object.assign(notes, modalNotes);
		writeFileSync(
			join(out, "modal-notes.json"),
			JSON.stringify(notes, null, 2),
		);
		console.log(JSON.stringify(notes, null, 2));
		c.close();
		await app.quit();
		fixture.cleanup();
		process.exit(0);
	}
	// 1. The home screen (the project's Super agent).
	await delay(2500);
	await snap(c, "01-home");
	// 2. A new chat on this computer: where the setup card sits.
	await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
	await waitFor(c, `document.querySelector('[data-kind=where-it-runs]')`);
	await chooseLocal(c);
	if (values.label === "new" && !values.off)
		notes.stepShown = await waitFor(
			c,
			`document.body.innerText.includes('Bring your coding sessions')`,
			25_000,
		);
	else await delay(2500);
	await snap(c, "04-composer");
	if (values.bulk) {
		const bulkNotes = await runBulk(c, app.pid);
		Object.assign(notes, bulkNotes);
		writeFileSync(join(out, "bulk-notes.json"), JSON.stringify(notes, null, 2));
		console.log(JSON.stringify(notes, null, 2));
		c.close();
		await app.quit();
		fixture.cleanup();
		process.exit(0);
	}
	if (values.label === "new" && notes.stepShown) {
		// 2. The step's button opens the shared dialog.
		await clickText(c, "button", "Choose sessions");
		notes.dialogFromStep = await waitFor(
			c,
			`document.querySelector('.agent-sessions-row')`,
		);
		await delay(400);
		await snap(c, "02-dialog-from-step");
		// 3. A session chosen there: the chip and the thread above the composer.
		await c.eval(
			`(() => { const el = [...document.querySelectorAll('.agent-sessions-row')].find(e => e.textContent.includes('fix the parser please')) ?? document.querySelector('.agent-sessions-row'); el.click(); })()`,
			false,
		);
		notes.chipFromStep = await waitFor(
			c,
			`document.querySelector('.continuing-chip')`,
			30_000,
		);
		await waitFor(
			c,
			`document.body.innerText.includes('Imported from')`,
			10_000,
		);
		await delay(600);
		await snap(c, "03-continuing-from-step");
	}

	// 4. The composer's own entry: new chat, This computer, the folder menu.
	await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
	await waitFor(c, `document.querySelector('[data-kind=where-it-runs]')`);
	await chooseLocal(c);
	if (!values.off) {
		await c.eval(
			`document.querySelector('[data-kind=local-folder] button').click()`,
			false,
		);
		await waitFor(
			c,
			`[...document.querySelectorAll('[role=option]')].some(e=>e.textContent.includes('Continue a session'))`,
		);
		await delay(300);
		await snap(c, "05-folder-menu");
		await clickText(c, "[role=option]", "Continue a session");
		await waitFor(c, `document.querySelector('.agent-sessions-row')`);
		await delay(400);
		await snap(c, "06-dialog");
		await c.eval(
			`(() => { const el = [...document.querySelectorAll('.agent-sessions-row')].find(e => e.textContent.includes('fix the parser please')) ?? document.querySelector('.agent-sessions-row'); el.click(); })()`,
			false,
		);
		await waitFor(c, `document.querySelector('.continuing-chip')`, 30_000);
		await waitFor(
			c,
			`document.body.innerText.includes('Imported from')`,
			10_000,
		);
		await delay(600);
		await snap(c, "07-continuing-preview");
	}

	// 5. Settings > Import.
	await c.send("Page.navigate", { url: `${stack.origin}/?settings=import` });
	await waitFor(c, `document.querySelector('.settings-panel')`, 40_000);
	await delay(2500);
	await snap(c, "08-settings-import");
	if (values.label === "new" && !values.off) {
		// Browse one agent: the same dialog, filtered.
		notes.browse = await clickText(c, ".settings-row button", "Browse");
		await waitFor(c, `document.querySelector('.agent-sessions-row')`);
		await delay(400);
		await snap(c, "09-settings-browse");
		await c.eval(
			`(() => { const el = [...document.querySelectorAll('.agent-sessions-row')].find(e => e.textContent.includes('fix the parser please')) ?? document.querySelector('.agent-sessions-row'); el.click(); })()`,
			false,
		);
		notes.chipFromSettings = await waitFor(
			c,
			`document.querySelector('.continuing-chip')`,
			40_000,
		);
		await waitFor(
			c,
			`document.body.innerText.includes('Imported from')`,
			10_000,
		);
		await delay(600);
		await snap(c, "10-continuing-from-settings");
	}
	writeFileSync(
		join(out, `${prefix}-notes.json`),
		JSON.stringify(notes, null, 2),
	);
	console.log(JSON.stringify(notes, null, 2));
	c.close();
} finally {
	await app.quit();
	fixture.cleanup();
}
