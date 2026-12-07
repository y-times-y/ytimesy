// The sidebar's Threads view and chats continued from coding sessions, in the real desktop app
// (hidden window, throwaway profile, ports and database, a fixture HOME of fake sessions;
// never your real sessions):
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/sidebar-view-proof.ts --out <dir> --shots <dir> \
//     [--sessions 300] [--port 19461]
//
// Needs stack.ts and `measure.ts --tests setup` in the same --out. Proves: a few hundred sessions
// across eight folders in the Threads list as ordinary rows; every group/sort mode; the saved
// choice surviving a reload without the default arrangement ever painting; 300 rows scrolling;
// the sidebar text never saying "Imported"; the first message allowing the chat's folder by
// itself; a missing folder offering the short choice. Page screenshots only (CDP
// Page.captureScreenshot); never the screen.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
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
		shots: { type: "string" },
		sessions: { type: "string", default: "300" },
		port: { type: "string", default: "19461" },
		/** Copy this Codex login (auth.json) into the throwaway HOME and use the plan model. */
		codexAuth: { type: "string" },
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
const SESSIONS = Number(values.sessions);
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"]')`;
const report: Record<string, unknown> = {};

// ---- the fixture: SESSIONS fake sessions across eight folders, plus a ninth that will be gone
const fixture = createAgentFixtureHome();
const base = join(fixture.home, "..");
const NAMES = [
	"widgets-api",
	"web-app",
	"billing",
	"docs-site",
	"mobile",
	"infra",
	"ops",
	"ml",
];
const GONE = "old-prototype";
const folderPath = (name: string) => join(base, "code", name);
for (const name of [...NAMES, GONE])
	mkdirSync(folderPath(name), { recursive: true });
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
function claudeSession(i: number, cwd: string, title: string) {
	const records = JSON.parse(
		JSON.stringify(claude21Records(cwd))
			.replaceAll("fix the parser please", title)
			.replaceAll("Parser fix", title),
	) as { sessionId?: string }[];
	for (const record of records)
		if (record.sessionId) record.sessionId = `view-${i}`;
	const file = claudeFile(fixture.home, cwd, `view-${i}`);
	writeJsonl(file, records);
	// Spread over about 40 days: the newest a few hours old.
	setMtime(file, Date.now() - (i + 1) * 3 * 3_600_000);
}
function codexSession(i: number, cwd: string, title: string) {
	const records = JSON.parse(
		JSON.stringify(codexItemModeRecords(cwd)).replaceAll(
			"install and test",
			title,
		),
	) as { payload?: { id?: string } }[];
	for (const record of records)
		if (record.payload?.id === "01a0-item")
			record.payload.id = `01a0-view-${i}`;
	const day = String(1 + (i % 27)).padStart(2, "0");
	const file = join(
		fixture.home,
		".codex",
		"sessions",
		"2026",
		"11",
		day,
		`rollout-2026-11-${day}T00-00-${String(i).padStart(2, "0")}-view${i}.jsonl`,
	);
	writeJsonl(file, records);
	setMtime(file, Date.now() - (i + 1) * 3 * 3_600_000 - 1_800_000);
}
for (let i = 3; i < SESSIONS; i++) {
	const name = NAMES[i % NAMES.length] as string;
	const title = `${TITLES[i % TITLES.length]} (${Math.floor(i / TITLES.length) + 1})`;
	if (i % 2 === 0) claudeSession(i, folderPath(name), title);
	else codexSession(i, folderPath(name), title);
}
// The three newest sessions are in a folder that is deleted before anyone continues them.
for (let i = 0; i < 3; i++)
	claudeSession(i, folderPath(GONE), `Prototype idea ${i + 1}`);

// ---- the profile: the base one plus ONLY the fixture repo as an allowed folder
const profile = join(out, "profile-view-proof");
copyProfile(join(out, "profile-base"), profile);
const file = join(profile, "local-chats.json");
const saved = JSON.parse(readFileSync(file, "utf8"));
saved.folders = [fixture.repo];
writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
if (values.codexAuth) {
	mkdirSync(join(out, "home", ".codex"), { recursive: true });
	writeFileSync(
		join(out, "home", ".codex", "auth.json"),
		readFileSync(values.codexAuth),
		{ mode: 0o600 },
	);
}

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
async function snap(c: Cdp, name: string, size = { width: 1280, height: 900 }) {
	await c.send("Emulation.setDeviceMetricsOverride", {
		...size,
		deviceScaleFactor: 1,
		mobile: false,
	});
	// A hidden window stalls CSS animations: a closed menu would stay half faded in the shot.
	if (!name.includes("menu-open"))
		await c.eval(
			`document.querySelectorAll('[data-slot="popover-content"][data-state="closed"]').forEach(e => { e.style.display = 'none'; })`,
			false,
		);
	await delay(500);
	const { data } = await c.send("Page.captureScreenshot", { format: "png" });
	writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
	await c.eval(
		`document.querySelectorAll('[data-slot="popover-content"]').forEach(e => { e.style.display = ''; })`,
		false,
	);
}
const SIDEBAR = `document.querySelector('#project-sidebar')`;
const sidebarHtml = (c: Cdp) =>
	c.eval<string>(`${SIDEBAR}?.outerHTML ?? ''`, false);
async function chooseView(c: Cdp, group: string, label: string) {
	await c.eval(
		`document.querySelector('.sidebar-view-trigger')?.click()`,
		false,
	);
	await waitFor(c, `document.querySelector('.sidebar-view-menu')`);
	await c.eval(
		`(() => { const s = [...document.querySelectorAll('.sidebar-view-section')].find(e => e.querySelector('.sidebar-view-heading')?.textContent === ${JSON.stringify(group)}); const b = [...(s?.querySelectorAll('button') ?? [])].find(e => e.textContent.trim() === ${JSON.stringify(label)}); b?.click(); })()`,
		false,
	);
	await delay(350);
}
async function closeMenu(c: Cdp) {
	await c.send("Input.dispatchKeyEvent", {
		type: "rawKeyDown",
		key: "Escape",
		code: "Escape",
		windowsVirtualKeyCode: 27,
	});
	await c.send("Input.dispatchKeyEvent", {
		type: "keyUp",
		key: "Escape",
		code: "Escape",
		windowsVirtualKeyCode: 27,
	});
	await delay(250);
}
/** What the Threads list shows: its groups and the first rows' titles. */
const THREADS_STATE = `(() => {
	const root = document.querySelector('.sidebar-threads-section');
	const groups = [...(root?.querySelectorAll('.sidebar-thread-group') ?? [])].map(g => ({
		kind: g.getAttribute('data-group-name'),
		title: g.querySelector('.sidebar-thread-group-title')?.textContent ?? '',
		rows: g.querySelectorAll('.sidebar-chat-row').length,
		first: [...g.querySelectorAll('.sidebar-chat-row .sidebar-chat-title')].slice(0, 3).map(e => e.textContent),
	}));
	const settled = root?.querySelector('.sidebar-settled-toggle')?.textContent ?? null;
	return { groups, settled, rows: root?.querySelectorAll('.sidebar-chat-row').length ?? 0 };
})()`;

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
	const consoleProblems: string[] = [];
	c.on("Runtime.consoleAPICalled", (p) => {
		if (p.type === "error" || p.type === "warning")
			consoleProblems.push(
				(p.args ?? [])
					.map((a: { value?: string }) => a.value ?? "")
					.join(" ")
					.slice(0, 300),
			);
	});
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
		const open = await c
			.eval<boolean>(
				`window.ytimesyDesktop.chats.list().then(r => r.available)`,
			)
			.catch(() => false);
		if (open) break;
		await delay(500);
	}
	await delay(2500);

	// ---- the bulk import (started from the page's bridge: no window)
	await c.eval(`window.ytimesyDesktop.local.agentSessions.importStart()`);
	const importStarted = Date.now();
	for (;;) {
		const status = await c.eval<{
			phase: string;
			imported: number;
			loading: number;
		}>(`window.ytimesyDesktop.local.agentSessions.importStatus()`);
		if (
			status.phase !== "running" &&
			status.imported >= SESSIONS &&
			status.loading === 0
		)
			break;
		if (Date.now() - importStarted > 600_000)
			throw new Error("import too slow");
		await delay(1000);
	}
	report.importSeconds = Math.round((Date.now() - importStarted) / 1000);
	const list = await c.eval<{
		chats: { id: string; folder?: string; title: string; imported?: unknown }[];
	}>("window.ytimesyDesktop.chats.list()");
	const imported = list.chats.filter((chat) => chat.imported);
	report.importedChats = imported.length;
	report.importedFolders = new Set(imported.map((chat) => chat.folder)).size;
	report.allowedAfterImport = (
		await c.eval<{ folders: string[] }>(`window.ytimesyDesktop.local.status()`)
	).folders;

	// ---- the sidebar, open
	await c.eval(
		`(() => { const b = document.querySelector('.left-sidebar-toggle'); if (document.documentElement.dataset.sidebar !== 'open') b?.click(); })()`,
		false,
	);
	await waitFor(
		c,
		`document.querySelector('.sidebar-threads-section')`,
		30_000,
	);
	await waitFor(
		c,
		`document.querySelectorAll('.sidebar-threads-section .sidebar-chat-row').length > 5`,
		60_000,
	);
	await delay(1200);
	const html = await sidebarHtml(c);
	report.imported_word_in_sidebar_markup = /imported/i.test(html);
	report.imported_word_in_sidebar_text = await c.eval<boolean>(
		`/imported/i.test(${SIDEBAR}.innerText)`,
		false,
	);
	report.importedSectionPresent = await c.eval<boolean>(
		`Boolean(document.querySelector('[data-section="imported"], #sidebar-section-imported'))`,
		false,
	);
	report.defaultState = await c.eval(THREADS_STATE, false);
	await snap(c, "01-status-last-activity-default");

	// ---- every mode
	const modes: [string, [string, string][]][] = [
		["02-status-created", [["Thread sort", "Created"]]],
		["03-status-name", [["Thread sort", "Name A to Z"]]],
		[
			"04-project-activity-activity",
			[
				["Group by", "Project"],
				["Thread sort", "Last activity"],
				["Project sort", "Last activity"],
			],
		],
		["05-project-activity-created", [["Project sort", "Created"]]],
		[
			"06-project-name-name",
			[
				["Thread sort", "Name A to Z"],
				["Project sort", "Name A to Z"],
			],
		],
		[
			"07-project-created-created",
			[
				["Thread sort", "Created"],
				["Project sort", "Created"],
			],
		],
	];
	const states: Record<string, unknown> = {};
	for (const [name, steps] of modes) {
		for (const [group, label] of steps) await chooseView(c, group, label);
		await closeMenu(c);
		await delay(300);
		states[name] = await c.eval(THREADS_STATE, false);
		report[`${name}_imported_word`] = await c.eval<boolean>(
			`/imported/i.test(${SIDEBAR}.innerText)`,
			false,
		);
		await snap(c, name);
	}
	report.modes = states;
	report.viewSaved = await c.eval<string | null>(
		`localStorage.getItem('ytimesy-sidebar-view')`,
		false,
	);

	// ---- the menu itself, open
	await c.eval(
		`document.querySelector('.sidebar-view-trigger')?.click()`,
		false,
	);
	await waitFor(c, `document.querySelector('.sidebar-view-menu')`);
	await snap(c, "08-view-menu-open");
	await closeMenu(c);

	// ---- scrolling 300 rows (project grouping, every group expanded)
	await c.eval(
		`document.querySelectorAll('.sidebar-threads-section .sidebar-settled-toggle').forEach(b => b.click())`,
		false,
	);
	await delay(500);
	const scroll = await c.eval<Record<string, number | boolean>>(
		`(() => {
			const box = document.querySelector('.sidebar-scroll');
			if (!box) return { found: false };
			const rows = document.querySelectorAll('.sidebar-threads-section .sidebar-chat-row').length;
			const before = box.scrollTop;
			box.scrollTop = box.scrollHeight;
			const last = [...document.querySelectorAll('.sidebar-threads-section .sidebar-chat-row')].at(-1);
			const lastBox = last?.getBoundingClientRect();
			const boxRect = box.getBoundingClientRect();
			return { found: true, rows, clientHeight: box.clientHeight, scrollHeight: box.scrollHeight, scrolled: box.scrollTop > before, lastRowInView: Boolean(lastBox && lastBox.bottom <= boxRect.bottom + 1 && lastBox.top >= boxRect.top - 1) };
		})()`,
		false,
	);
	report.scroll = scroll;
	await snap(c, "09-scrolled-to-end");
	await c.eval(
		`document.querySelector('.sidebar-scroll').scrollTop = 0`,
		false,
	);
	// back to the status view for the status-mode scroll (Settled opened)
	await chooseView(c, "Group by", "Status");
	await closeMenu(c);
	await c.eval(
		`(() => { const t = document.querySelector('.sidebar-threads-section .sidebar-settled-toggle'); if (t?.getAttribute('aria-expanded') !== 'true') t?.click(); })()`,
		false,
	);
	await delay(600);
	report.scrollStatus = await c.eval(
		`(() => { const box = document.querySelector('.sidebar-scroll'); const rows = document.querySelectorAll('.sidebar-threads-section .sidebar-chat-row').length; box.scrollTop = box.scrollHeight; return { rows, scrollHeight: box.scrollHeight, clientHeight: box.clientHeight, scrollTop: box.scrollTop }; })()`,
		false,
	);
	await snap(c, "10-status-settled-open-scrolled");
	await c.eval(
		`document.querySelector('.sidebar-scroll').scrollTop = 0`,
		false,
	);

	// ---- reload keeps the choice, with no snap: project grouping by name saved
	await chooseView(c, "Group by", "Project");
	await chooseView(c, "Project sort", "Name A to Z");
	await closeMenu(c);
	await c.send("Page.addScriptToEvaluateOnNewDocument", {
		source: `(() => {
			window.__snaps = { statusVisible: 0, samples: 0, firstVisibleKind: null, holdSeen: false };
			const check = () => {
				const body = document.querySelector('.sidebar-thread-body');
				if (!body) return;
				window.__snaps.samples++;
				const hidden = getComputedStyle(body).visibility === 'hidden';
				if (hidden) window.__snaps.holdSeen = true;
				const status = body.querySelector('[data-group-name="done"], [data-group-name="working"], [data-group-name="needs-you"]');
				if (!hidden && status) window.__snaps.statusVisible++;
				if (!hidden && !window.__snaps.firstVisibleKind)
					window.__snaps.firstVisibleKind = body.querySelector('[data-group-name]')?.getAttribute('data-group-name') ?? 'none';
			};
			new MutationObserver(check).observe(document, { subtree: true, childList: true, attributes: true });
			document.addEventListener('readystatechange', check);
			window.__shifts = [];
			try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__shifts.push(e.value); }).observe({ type: 'layout-shift', buffered: true }); } catch {}
		})()`,
	});
	consoleProblems.length = 0;
	await c.send("Page.reload", { ignoreCache: false });
	await waitFor(
		c,
		`document.querySelector('.sidebar-thread-group[data-group-name="project"]')`,
		60_000,
	);
	await delay(2500);
	report.reload = await c.eval(
		`({ snaps: window.__snaps, layoutShift: window.__shifts.reduce((a, b) => a + b, 0), view: localStorage.getItem('ytimesy-sidebar-view'), htmlHold: document.documentElement.dataset.threadView ?? null, firstGroup: document.querySelector('.sidebar-thread-group')?.getAttribute('data-group-name'), projectHeadings: [...document.querySelectorAll('.sidebar-thread-group-title')].slice(0, 4).map(e => e.textContent) })`,
		false,
	);
	report.reloadConsole = consoleProblems.filter((text) =>
		/hydrat|did not match|didn't match|#418|#419|#421|#422|#423|#425|server rendered|switched to client rendering/i.test(
			text,
		),
	);
	await snap(c, "11-after-reload-keeps-project-name");
	// back to the default
	await chooseView(c, "Group by", "Status");
	await chooseView(c, "Thread sort", "Last activity");
	await closeMenu(c);

	// ---- continuing a chat: the first message allows its folder by itself
	const openChat = async (id: string) => {
		for (let attempt = 0; attempt < 3; attempt++) {
			const clicked = await c?.eval<boolean>(
				`(() => { const row = document.querySelector('.sidebar-chat-row[data-chat-id="${id}"] button.sidebar-chat'); if (!row) return false; row.click(); return true; })()`,
				false,
			);
			if (clicked) return true;
			await c?.eval(
				`document.querySelectorAll('.sidebar-threads-section .sidebar-settled-toggle[aria-expanded="false"]').forEach(b => b.click())`,
				false,
			);
			await delay(400);
		}
		return false;
	};
	const send = async (text: string) => {
		await c?.eval(`${COMPOSER}?.focus()`, false);
		await c?.send("Input.insertText", { text });
		await delay(300);
		await c?.key("Enter", { code: "Enter", key: "Enter", vk: 13 });
	};
	const mine = imported.find(
		(chat) => chat.folder === folderPath(NAMES[0] as string),
	);
	if (!mine) throw new Error("no imported chat in the first folder");
	report.continueFolder = mine.folder;
	report.allowedBeforeSend = (
		await c.eval<{ folders: string[] }>(`window.ytimesyDesktop.local.status()`)
	).folders;
	report.opened = await openChat(mine.id);
	await waitFor(c, COMPOSER, 30_000);
	await delay(3000);
	report.composerText = await c.eval<string>(
		`(document.querySelector('.composer, form, [data-kind="chat-place"]')?.closest('main, section, div')?.innerText ?? document.body.innerText).slice(-600)`,
		false,
	);
	report.chatPlaceText = await c.eval<string>(
		`document.querySelector('[data-kind="chat-place"], .chat-place')?.innerText ?? ''`,
		false,
	);
	report.addFolderPromptBeforeSend = await c.eval<boolean>(
		`/add (its )?folder to continue/i.test(document.body.innerText)`,
		false,
	);
	await snap(c, "12-imported-chat-open-before-send");
	await send("Say hello in one short sentence.");
	await waitFor(
		c,
		`document.querySelector('[data-kind="using-folder"]')`,
		30_000,
	);
	await delay(1500);
	report.usingLine = await c.eval<string>(
		`document.querySelector('[data-kind="using-folder"]')?.innerText ?? ''`,
		false,
	);
	report.allowedAfterSend = (
		await c.eval<{ folders: string[] }>(`window.ytimesyDesktop.local.status()`)
	).folders;
	// wait for a reply: an assistant message after the sent text
	report.replied = await waitFor(
		c,
		`/hello|hi |hey|Hello/i.test(document.body.innerText) && !document.querySelector('[data-turn-status="running"]')`,
		120_000,
	);
	await delay(2500);
	report.afterReplyText = await c.eval<string>(
		`document.body.innerText.slice(-700)`,
		false,
	);
	await snap(c, "13-first-message-reply-folder-allowed");

	// ---- a missing folder: the short choice, nothing sent
	rmSync(folderPath(GONE), { recursive: true, force: true });
	const gone = imported.find((chat) => chat.folder === folderPath(GONE));
	if (!gone) throw new Error("no imported chat in the missing folder");
	report.goneOpened = await openChat(gone.id);
	await waitFor(c, COMPOSER, 30_000);
	await delay(2500);
	await send("Continue this idea.");
	report.choiceShown = await waitFor(
		c,
		`document.querySelector('[data-kind="folder-choice"]')`,
		30_000,
	);
	report.choiceText = await c.eval<string>(
		`document.querySelector('[data-kind="folder-choice"]')?.innerText ?? ''`,
		false,
	);
	report.choiceDraftKept = await c.eval<string>(
		`${COMPOSER}?.value ?? ''`,
		false,
	);
	report.allowedAfterMissing = (
		await c.eval<{ folders: string[] }>(`window.ytimesyDesktop.local.status()`)
	).folders;
	await snap(c, "14-missing-folder-choice");
	// Continue without files
	await c.eval(
		`[...document.querySelectorAll('[data-kind="folder-choice"] button')].find(b => /without files/i.test(b.textContent))?.click()`,
		false,
	);
	report.withoutFilesUsing = await waitFor(
		c,
		`document.querySelector('[data-kind="using-folder"]')`,
		30_000,
	);
	await delay(3000);
	report.withoutFilesLine = await c.eval<string>(
		`document.querySelector('[data-kind="using-folder"]')?.innerText ?? ''`,
		false,
	);
	await snap(c, "15-without-files-sent");
	report.sidebarWordAfter = await c.eval<boolean>(
		`/imported/i.test(${SIDEBAR}.innerText)`,
		false,
	);
} finally {
	writeFileSync(join(shots, "report.json"), JSON.stringify(report, null, 2));
	console.log(JSON.stringify(report, null, 2));
	c?.close();
	await app.quit();
	fixture.cleanup();
}
process.exit(0);
