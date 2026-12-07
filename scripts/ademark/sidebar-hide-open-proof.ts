// Hide on hover and "Open as project" on imported folders, in the real desktop app (hidden window,
// throwaway profile, ports and database, a fixture HOME of fake sessions; never your real sessions):
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/sidebar-hide-open-proof.ts --out <dir> --shots <dir> [--port 19471]
//
// Needs stack.ts and `measure.ts --tests setup` in the same --out. Page screenshots only (CDP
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
const report: Record<string, unknown> = {};

// ---- the fixture: sessions in two folders that this computer has NOT allowed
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
		const id = `hide-${n}`;
		for (const record of records) if (record.sessionId) record.sessionId = id;
		const file = claudeFile(fixture.home, cwd, id);
		writeJsonl(file, records);
		setMtime(file, Date.now() - (n + 1) * 3 * 3_600_000);
		n++;
	}
}
const TOTAL = n;

const profile = join(out, "profile-hide-open-proof");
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
async function hover(c: Cdp, selector: string) {
	const box = await c.eval<{ x: number; y: number } | null>(
		`(() => { const e = ${selector}; if (!e) return null; e.scrollIntoView({block:'center'}); const r = e.getBoundingClientRect(); return { x: r.x + Math.min(r.width / 2, 120), y: r.y + r.height / 2 }; })()`,
		false,
	);
	if (!box) return false;
	await c.send("Input.dispatchMouseEvent", {
		type: "mouseMoved",
		x: box.x,
		y: box.y,
	});
	await delay(350);
	return true;
}
async function click(c: Cdp, selector: string) {
	const box = await c.eval<{ x: number; y: number } | null>(
		`(() => { const e = ${selector}; if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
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
const THREADS = `document.querySelector('.sidebar-threads-section')`;
const STATE = `(() => {
	const root = ${THREADS};
	return {
		groups: [...(root?.querySelectorAll('.sidebar-thread-group') ?? [])].map(g => ({
			title: g.querySelector('.sidebar-thread-group-name')?.textContent ?? '',
			rows: [...g.querySelectorAll('.sidebar-chat-row .sidebar-chat-title')].map(e => e.textContent),
		})),
		filter: document.querySelector('.sidebar-thread-filter')?.textContent ?? null,
		superAgent: [...document.querySelectorAll('.sidebar-y2-row')].map(e => e.textContent),
	};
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
	const listIds = () =>
		c?.eval<string[]>(
			`window.ytimesyDesktop.chats.list().then(r => r.chats.filter(x => x.imported).map(x => x.id))`,
		) as Promise<string[]>;
	const importedBefore = await listIds();
	report.importedBefore = importedBefore.length;

	// ---- the sidebar, grouped by project
	await c.eval(
		`(() => { const b = document.querySelector('.left-sidebar-toggle'); if (document.documentElement.dataset.sidebar !== 'open') b?.click(); })()`,
		false,
	);
	await waitFor(c, `${THREADS}`, 30_000);
	await waitFor(
		c,
		`${THREADS}.querySelectorAll('.sidebar-chat-row').length >= ${TOTAL}`,
		60_000,
	);
	await c.eval(
		`document.querySelector('.sidebar-view-trigger')?.click()`,
		false,
	);
	await waitFor(c, `document.querySelector('.sidebar-view-menu')`);
	await c.eval(
		`(() => { const s = [...document.querySelectorAll('.sidebar-view-section')].find(e => e.querySelector('.sidebar-view-heading')?.textContent === 'Group by'); [...s.querySelectorAll('button')].find(e => e.textContent.trim() === 'Project')?.click(); })()`,
		false,
	);
	await c.send("Input.dispatchKeyEvent", {
		type: "rawKeyDown",
		key: "Escape",
		code: "Escape",
		windowsVirtualKeyCode: 27,
	});
	await delay(600);
	report.groupedBefore = await c.eval(STATE, false);
	await snap(c, "01-grouped", true);

	// ---- feature 1: hide on hover
	const firstRow = `${THREADS}.querySelector('.sidebar-chat-row')`;
	report.hoverFound = await hover(c, firstRow);
	report.hideButton = await c.eval(
		`(() => { const b = ${firstRow}?.querySelector('.sidebar-chat-archive'); if (!b) return null; const cs = getComputedStyle(b); return { label: b.getAttribute('aria-label'), title: b.title, width: cs.width, opacity: cs.opacity }; })()`,
		false,
	);
	await snap(c, "02-hover-row", true);
	const hiddenTitle = await c.eval<string>(
		`${firstRow}.querySelector('.sidebar-chat-title').textContent`,
		false,
	);
	await click(c, `${firstRow}.querySelector('.sidebar-chat-archive')`);
	await delay(1200);
	report.afterHide = {
		rowCount: await c.eval<number>(
			`${THREADS}.querySelectorAll('.sidebar-chat-row').length`,
			false,
		),
		stillListed: await c.eval<boolean>(
			`[...${THREADS}.querySelectorAll('.sidebar-chat-title')].some(e => e.textContent === ${JSON.stringify(hiddenTitle)})`,
			false,
		),
		toast: await c.eval<string>(
			`document.querySelector('[data-sonner-toast]')?.textContent ?? ''`,
			false,
		),
		bridgeImported: (await listIds()).length,
	};
	await snap(c, "03-after-hide-toast", true);
	// Undo brings it back at once.
	await click(
		c,
		`document.querySelector('[data-sonner-toast] button[data-button], [data-sonner-toast] [data-action]')`,
	);
	await delay(1200);
	report.afterUndo = {
		rowCount: await c.eval<number>(
			`${THREADS}.querySelectorAll('.sidebar-chat-row').length`,
			false,
		),
		bridgeImported: (await listIds()).length,
	};
	// Hide again, then prove it survives a reload and a fresh import.
	await hover(c, firstRow);
	await click(c, `${firstRow}.querySelector('.sidebar-chat-archive')`);
	await delay(1000);
	const hiddenId = importedBefore.find(
		(id) => !(importedBefore.length && false) && id,
	);
	await c.send("Page.reload");
	await delay(4000);
	await waitFor(c, THREADS, 40_000);
	await delay(1500);
	report.afterReload = {
		rowCount: await c.eval<number>(
			`${THREADS}.querySelectorAll('.sidebar-chat-row').length`,
			false,
		),
		bridgeImported: (await listIds()).length,
	};
	await c.eval(`window.ytimesyDesktop.local.agentSessions.importStart()`);
	await delay(8000);
	report.afterReimport = {
		rowCount: await c.eval<number>(
			`${THREADS}.querySelectorAll('.sidebar-chat-row').length`,
			false,
		),
		bridgeImported: (await listIds()).length,
	};
	void hiddenId;

	// ---- feature 2: Open as project on the shop-app folder
	const heading = `[...document.querySelectorAll('.sidebar-thread-group-title')].find(h => h.querySelector('.sidebar-thread-group-name')?.textContent === 'shop-app')`;
	report.openActionBefore = await hover(c, heading);
	report.openAction = await c.eval(
		`(() => { const b = (${heading})?.querySelector('.sidebar-group-action'); return b ? { text: b.textContent, opacity: getComputedStyle(b).opacity } : null; })()`,
		false,
	);
	await snap(c, "04-hover-heading", true);
	await click(c, `(${heading})?.querySelector('.sidebar-group-action')`);
	let opened = false;
	for (let i = 0; i < 40; i++) {
		await delay(500);
		opened = await c.eval<boolean>(
			`Object.keys(JSON.parse(localStorage.getItem('ytimesy:folder-projects') || '{}')).length > 0`,
			false,
		);
		if (opened) break;
	}
	report.folderProjectSaved = opened;
	report.folderMap = await c.eval(
		`localStorage.getItem('ytimesy:folder-projects')`,
		false,
	);
	await delay(4000);
	report.toasts = await c.eval<string>(
		`[...document.querySelectorAll('[data-sonner-toast]')].map(e => e.textContent).join(' | ')`,
		false,
	);
	report.afterOpen = await c.eval(STATE, false);
	report.actionAfter = await c.eval(
		`(() => { const h = [...document.querySelectorAll('.sidebar-thread-group-title')].find(h => h.querySelector('.sidebar-thread-group-name')?.textContent === 'shop-app'); return Boolean(h?.querySelector('.sidebar-group-action')); })()`,
		false,
	);
	await snap(c, "05-after-open-as-project", true);
	await delay(3000);
	report.afterOpenLater = await c.eval(STATE, false);
	await snap(c, "06-later", true);
} finally {
	c?.close();
	app.kill();
	writeFileSync(join(shots, "report.json"), JSON.stringify(report, null, 2));
	console.log(JSON.stringify(report, null, 2));
}
