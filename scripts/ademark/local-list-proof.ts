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
		const id = `list-${n}`;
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

const profile = join(out, "profile-local-list-proof");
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

	// ---- the bulk import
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
	report.importedChats = (await c.eval<unknown[]>(LIST)).length;

	// ---- the one list
	await c.eval(
		`(() => { const b = document.querySelector('.left-sidebar-toggle'); if (document.documentElement.dataset.sidebar !== 'open') b?.click(); })()`,
		false,
	);
	await waitFor(c, THREADS, 30_000);
	await waitFor(c, `${ROWS}.length >= 5`, 60_000);
	// Grouped by project, so every folder's sessions are in view (a group folds past five).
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
	report.rows = await c.eval(ROW_FACTS, false);
	report.sidebarMentionsImported = await c.eval<boolean>(
		`/imported/i.test(document.querySelector('.project-sidebar')?.innerText ?? '')`,
		false,
	);
	await snap(c, "01-list", true);

	// ---- search finds an imported thread like any other
	await c.eval(
		`document.querySelector('.sidebar-search-toggle')?.click()`,
		false,
	);
	await waitFor(c, `document.querySelector('.sidebar-search-input')`);
	await c.eval(
		`document.querySelector('.sidebar-search-input').focus()`,
		false,
	);
	await c.send("Input.insertText", { text: "notes-app task 2" });
	await delay(1800);
	report.searchField = await c.eval<string>(
		`document.querySelector('.sidebar-search-input')?.value ?? null`,
		false,
	);
	report.search = await c.eval(
		`[...document.querySelectorAll('#sidebar-search-results .sidebar-chat-row .sidebar-chat-title')].map(e => e.textContent)`,
		false,
	);
	await snap(c, "02-search", true);
	await c.eval(
		`document.querySelector('.sidebar-search-toggle[aria-expanded=true]')?.click()`,
		false,
	);
	await delay(800);

	// ---- open one: its history shows, through the ordinary open path
	const wanted = "shop-app task 3";
	const targetRow = `[...${ROWS}].find(r => r.querySelector('.sidebar-chat-title')?.textContent === ${JSON.stringify(wanted)})`;
	await openSidebar(c);
	const superAgentPath = await c.eval<string>("location.pathname", false);
	await click(c, `(${targetRow})?.querySelector('button.sidebar-chat')`);
	await waitFor(
		c,
		`location.pathname !== ${JSON.stringify(superAgentPath)}`,
		15_000,
	);
	await delay(2000);
	const openedUrl = await c.eval<string>("location.pathname", false);
	const importedId = openedUrl.split("/thread/")[1] ?? "";
	report.opened = {
		path: openedUrl,
		title: await c.eval<string>(
			`document.querySelector('.session-title')?.textContent ?? ''`,
			false,
		),
		showsHistory: await c.eval<boolean>(
			`document.body.innerText.includes(${JSON.stringify(wanted)})`,
			false,
		),
		composer: await c.eval<boolean>(`Boolean(${COMPOSER})`, false),
		newChatLayout: await c.eval<boolean>(
			`document.querySelector('.welcome-panel')?.getAttribute('data-layout') === 'empty'`,
			false,
		),
		row: (
			await c.eval<
				{ title: string; meta: string[]; modelTitle: string | null }[]
			>(ROW_FACTS, false)
		).find((r) => r.title === wanted),
	};
	await snap(c, "03-opened");

	// ---- Archive, Undo, reload: the row leaves, returns, leaves and stays gone
	const firstRow = `${ROWS}[0]`;
	await openSidebar(c);
	await hover(c, firstRow);
	const archiveButton = await c.eval(
		`(() => { const b = ${firstRow}?.querySelector('.sidebar-chat-archive'); return b ? { label: b.getAttribute('aria-label'), title: b.title } : null; })()`,
		false,
	);
	const count = () =>
		c?.eval<number>(`${ROWS}.length`, false) as Promise<number>;
	const before = await count();
	const firstTitle = await c.eval<string>(
		`${firstRow}.querySelector('.sidebar-chat-title').textContent`,
		false,
	);
	await click(c, `${firstRow}?.querySelector('.sidebar-chat-archive')`);
	await delay(1200);
	const toast = await c.eval<string>(
		`document.querySelector('[data-sonner-toast]')?.textContent ?? ''`,
		false,
	);
	const afterArchive = await count();
	report.toastHtml = await c.eval<string>(
		`document.querySelector('[data-sonner-toast]')?.outerHTML.slice(0, 700) ?? ''`,
		false,
	);
	// The toast's own Undo button (its click handler is the page's, not a driver trick).
	await c.eval(
		`document.querySelector('[data-sonner-toast] button[data-button]')?.click()`,
		false,
	);
	const undone = await waitFor(c, `${ROWS}.length === ${before}`, 10_000);
	report.undoInStore = (await c.eval<{ title: string | null }[]>(LIST)).some(
		(chat) => chat.title === firstTitle,
	);
	report.toastAfterUndoClick = await c.eval<string>(
		`document.querySelector('[data-sonner-toast]')?.textContent ?? '(gone)'`,
		false,
	);
	const afterUndo = await count();
	await hover(c, firstRow);
	const secondTitle = await c.eval<string>(
		`${firstRow}.querySelector('.sidebar-chat-title').textContent`,
		false,
	);
	await c.eval(
		`${firstRow}?.querySelector('.sidebar-chat-archive')?.click()`,
		false,
	);
	await delay(1500);
	report.archivedAgain = secondTitle;
	await c.send("Page.reload");
	await delay(4000);
	await waitFor(c, THREADS, 40_000);
	await delay(2000);
	report.archive = {
		button: archiveButton,
		toast,
		undoRestoredTheRow: undone,
		rows: { before, afterArchive, afterUndo, afterReload: await count() },
		archivedTitleStillListed: await c.eval<boolean>(
			`[...${THREADS}.querySelectorAll('.sidebar-chat-title')].some(e => e.textContent === ${JSON.stringify(secondTitle)})`,
			false,
		),
	};

	// ---- the first message of an imported chat: an ordinary send, on this computer
	const second = `[...${ROWS}].find(r => r.querySelector('.sidebar-chat-title')?.textContent === ${JSON.stringify(wanted)})`;
	await openSidebar(c);
	await click(c, `(${second})?.querySelector('button.sidebar-chat')`);
	await waitFor(c, `location.pathname === '/thread/${importedId}'`, 15_000);
	await delay(2500);
	// A local model on this computer for the message (the scripted one).
	await c.eval(
		`document.querySelector('#session-harness-select')?.click()`,
		false,
	);
	const modelOpen = await waitFor(
		c,
		`document.querySelector('[data-local-source] [data-model-option]')`,
		15_000,
	);
	report.localModelListed = modelOpen;
	if (modelOpen)
		await c.eval(
			`document.querySelector('[data-local-source] [data-model-option]').click()`,
			false,
		);
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	const text = "Please continue this one";
	await c.eval(`${COMPOSER}.focus()`, false);
	await c.send("Input.insertText", { text });
	for (let i = 0; i < 3; i++) {
		await delay(400);
		await press(c, { key: "Enter", code: "Enter", vk: 13 });
		if (
			await waitFor(
				c,
				`document.body.innerText.includes(${JSON.stringify(text)})`,
				6000,
			)
		)
			break;
	}
	report.answerShown = await waitFor(
		c,
		`document.body.innerText.includes(${JSON.stringify(ANSWER)})`,
		60_000,
	);
	await delay(3000);
	const chats =
		await c.eval<
			{
				id: string;
				title: string | null;
				projectId?: string;
				folder?: string;
			}[]
		>(LIST);
	const same = chats.filter((chat) => chat.id === importedId);
	report.afterFirstMessage = {
		path: await c.eval<string>("location.pathname", false),
		sameChatId:
			(await c.eval<string>("location.pathname", false)) ===
			`/thread/${importedId}`,
		entriesWithThatId: same.length,
		projectId: same[0]?.projectId ?? null,
		titleRowsInSidebar: await c.eval<number>(
			`[...${THREADS}.querySelectorAll('.sidebar-chat-title')].filter(e => e.textContent === ${JSON.stringify(wanted)}).length`,
			false,
		),
		historyKept: await c.eval<boolean>(
			`document.body.innerText.includes(${JSON.stringify(wanted)})`,
			false,
		),
		rowNow: (
			await c.eval<
				{ title: string; meta: string[]; laptopTitle: string | null }[]
			>(ROW_FACTS, false)
		).filter((r) => r.title === wanted),
		groupsNow: await c.eval(
			`[...${THREADS}.querySelectorAll('.sidebar-thread-group-name')].map(e => e.textContent)`,
			false,
		),
	};
	await snap(c, "04-after-first-message");
	// Later: still one row for the chat, and where the app now keeps it.
	await delay(9000);
	const later = (await c.eval<{ id: string; projectId?: string }[]>(LIST)).find(
		(chat) => chat.id === importedId,
	);
	report.later = {
		projectId: later?.projectId ?? null,
		titleRows: await c.eval<number>(
			`[...${THREADS}.querySelectorAll('.sidebar-chat-title')].filter(e => e.textContent === ${JSON.stringify(wanted)}).length`,
			false,
		),
		toasts: await c.eval<string>(
			`[...document.querySelectorAll('[data-sonner-toast]')].map(e => e.textContent).join(' | ')`,
			false,
		),
	};
} finally {
	c?.close();
	app.kill();
	writeFileSync(
		join(shots, "local-list-report.json"),
		JSON.stringify(report, null, 2),
	);
	console.log(JSON.stringify(report, null, 2));
}
