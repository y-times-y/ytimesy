// The sidebar's chat search in the real desktop app, on SYNTHETIC sessions (hidden window, throwaway profile and
// database, a fixture HOME; never your real sessions), and in a plain browser build of the web app:
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/sidebar-search-proof.ts --out <dir> [--sessions 300] [--port 49060] [--chrome <path>]
//
// Needs stack.ts running and `measure.ts --tests setup` done in the same --out. Checks, in the app: a title query,
// a project query, a body-text query (the local text index) with its highlight, a Settled match, the empty state,
// Escape, the keyboard shortcut, Down and Enter on a result, the query kept after opening, typing lag with the full
// list; and, in a headless Chrome on the stack's web origin, the title and project search.
// Page screenshots only (CDP Page.captureScreenshot); never the screen.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { chromium } from "playwright-core";
import { createAgentFixtureHome } from "../../src/local-sessions/test-fixture-home";
import {
	claudeFile,
	setMtime,
	writeJsonl,
} from "../../src/local-sessions/test-fixtures";
import { Cdp, copyProfile, launch, pageTarget } from "./lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		sessions: { type: "string", default: "300" },
		port: { type: "string", default: "49060" },
		chrome: { type: "string" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	modelUrl: string;
	cookie: string;
};
const shots = join(out, "shots-search");
mkdirSync(shots, { recursive: true });
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"]')`;
const DIALOG = `document.querySelector('[role=dialog]')`;
const SESSIONS = Number(values.sessions);
const API = "window.ytimesyDesktop.local.agentSessions";
const FIELD = `document.querySelector('.sidebar-search-input')`;
const RESULTS = `document.querySelector('#sidebar-search-results')`;
const BODY_WORD = "zephyrquartz";

// ---- the fixture: SESSIONS sessions in six folders; a few with known words
const fixture = createAgentFixtureHome();
const base = join(fixture.home, "..");
const FOLDERS = [
	"widgets-api",
	"web-app",
	"billing-core",
	"docs-site",
	"mobile",
	"infra-tools",
];
const folderPaths = FOLDERS.map((name) => {
	const dir = join(base, "code", name);
	mkdirSync(dir, { recursive: true });
	try {
		execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
		writeFileSync(join(dir, "README.md"), `# ${name}\n`);
		execFileSync("git", ["add", "."], { cwd: dir });
		execFileSync(
			"git",
			[
				"-c",
				"user.name=t",
				"-c",
				"user.email=t@example.com",
				"commit",
				"-q",
				"-m",
				"init",
			],
			{ cwd: dir },
		);
	} catch {
		// a plain folder
	}
	return dir;
});
const TOPICS = [
	"Fix the login redirect loop",
	"Refactor the invoice export",
	"Add a dark mode toggle",
	"Tighten the retry policy",
	"Trace the slow checkout query",
	"Rename the settings module",
	"Cache the pricing lookup",
	"Document the release steps",
	"Split the large upload handler",
	"Review the schema migration",
];
const titleFor = (n: number) => {
	if (n === 251) return "Archive the legacy quokka exports";
	if (n === 137) return "Tidy the changelog wording";
	return `${TOPICS[n % TOPICS.length]} ${n}`;
};
const stamp = (t: number) =>
	new Date(Date.UTC(2026, 10, 1, 0, 0, t)).toISOString();
function records(cwd: string, id: string, title: string, n: number) {
	const envelope = (extra: object) => ({
		cwd,
		sessionId: id,
		version: "2.1.296",
		gitBranch: n === 52 ? "feat/oauth-rework" : "main",
		isSidechain: false,
		userType: "external",
		entrypoint: "cli",
		...extra,
	});
	const list: object[] = [];
	for (let t = 0; t < 4; t++) {
		list.push(
			envelope({
				type: "user",
				message: {
					role: "user",
					content: t === 0 ? title : `follow-up ${t} on the same task`,
				},
				timestamp: stamp(t * 2),
			}),
		);
		const answer =
			n === 137 && t === 2
				? `The flaky part was the ${BODY_WORD} cache warmup racing the first request.`
				: `Answer ${t} for item ${n}.`;
		list.push(
			envelope({
				type: "assistant",
				message: {
					id: `m${t}`,
					model: "claude-test-1",
					role: "assistant",
					content: [{ type: "text", text: answer }],
				},
				timestamp: stamp(t * 2 + 1),
			}),
		);
	}
	return list;
}
for (let n = 0; n < SESSIONS; n++) {
	const cwd = folderPaths[n % folderPaths.length] as string;
	const id = `search-${n}`;
	const file = claudeFile(fixture.home, cwd, id);
	writeJsonl(file, records(cwd, id, titleFor(n), n));
	setMtime(file, Date.now() - (n + 1) * 40 * 60_000);
}
console.log(`fixture: ${SESSIONS} sessions`);

// ---- helpers
async function waitFor(c: Cdp, expression: string, timeoutMs = 30_000) {
	const end = Date.now() + timeoutMs;
	for (;;) {
		try {
			if (await c.eval<boolean>(`Boolean(${expression})`, false)) return true;
		} catch {
			// navigating
		}
		if (Date.now() > end) return false;
		await delay(50);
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
async function shot(c: Cdp, name: string) {
	const { data } = await c.send("Page.captureScreenshot", { format: "png" });
	writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
}
const pct = (list: number[], p: number) =>
	[...list].sort((a, b) => a - b)[
		Math.min(list.length - 1, Math.floor(list.length * p))
	] ?? 0;
const summary = (list: number[]) => ({
	p50: Math.round(pct(list, 0.5) * 10) / 10,
	p95: Math.round(pct(list, 0.95) * 10) / 10,
	max: Math.round(Math.max(...list) * 10) / 10,
	samples: list.length,
});
const VISIBLE_PATCH = `Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get() { return window.__ytHidden ? 'hidden' : 'visible'; } }); Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get() { return Boolean(window.__ytHidden); } });`;

/** What the open search shows, read from the page. */
const READ = `(() => {
	const rows = [...document.querySelectorAll('#sidebar-search-results .sidebar-chat-row[data-chat-id]')];
	const settled = document.querySelector('#sidebar-search-results [data-group-name="settled"]');
	return {
		searching: Boolean(document.querySelector('#sidebar-search-results[data-searching]')),
		field: document.querySelector('.sidebar-search-input')?.value ?? null,
		count: rows.length,
		titles: rows.slice(0, 5).map(r => r.querySelector('.sidebar-chat-title')?.textContent ?? ''),
		projects: rows.slice(0, 5).map(r => r.querySelector('.sidebar-chat-meta-project')?.textContent ?? ''),
		marks: rows.slice(0, 5).map(r => [...r.querySelectorAll('mark')].map(m => m.textContent)),
		snippet: rows[0]?.querySelector('.sidebar-chat-snippet')?.textContent ?? null,
		settledHeading: settled?.querySelector('h4')?.textContent ?? null,
		settledRows: settled ? settled.querySelectorAll('.sidebar-chat-row').length : 0,
		empty: document.querySelector('#sidebar-search-results .sidebar-empty')?.textContent ?? null,
		note: document.querySelector('.sidebar-search-note')?.textContent ?? null,
		status: document.querySelector('.sidebar-search [role=status]')?.textContent ?? null,
		active: document.querySelector('#sidebar-search-results [data-search-active=true]')?.getAttribute('data-chat-id') ?? null,
		activeDescendant: document.querySelector('.sidebar-search-input')?.getAttribute('aria-activedescendant') ?? null,
		selected: document.querySelector('#project-sidebar .sidebar-chat-row[data-selected=true]')?.getAttribute('data-chat-id') ?? null,
		focusInField: document.activeElement === document.querySelector('.sidebar-search-input'),
	};
})()`;
type View = {
	searching: boolean;
	field: string | null;
	count: number;
	titles: string[];
	projects: string[];
	marks: string[][];
	snippet: string | null;
	settledHeading: string | null;
	settledRows: number;
	empty: string | null;
	note: string | null;
	status: string | null;
	active: string | null;
	activeDescendant: string | null;
	selected: string | null;
	focusInField: boolean;
};
const read = (c: Cdp) => c.eval<View>(READ, false);

async function typeText(c: Cdp, text: string, gapMs = 30) {
	for (const ch of text) {
		await c.send("Input.insertText", { text: ch });
		if (gapMs) await delay(gapMs);
	}
}
async function clearField(c: Cdp) {
	await c.eval(
		`(() => { const f = ${FIELD}; if (!f) return; const s = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; s.call(f, ''); f.dispatchEvent(new Event('input', { bubbles: true })); })()`,
		false,
	);
	await waitFor(c, `!${RESULTS}?.hasAttribute('data-searching')`, 5000);
}
/** Types `query` and waits for the list to show its answer. */
async function search(c: Cdp, query: string, settle = 600) {
	await c.eval(`${FIELD}.focus()`, false);
	await clearField(c);
	await typeText(c, query, 25);
	await waitFor(c, `${RESULTS}?.hasAttribute('data-searching')`, 5000);
	await delay(settle);
	return read(c);
}

const notes: Record<string, unknown> = { sessions: SESSIONS };
const profile = join(out, "profile-search");
copyProfile(join(out, "profile-base"), profile);
const file = join(profile, "local-chats.json");
const saved = JSON.parse(readFileSync(file, "utf8"));
saved.folders = [
	...new Set([...(saved.folders ?? []), fixture.repo, ...folderPaths]),
];
writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
const port = Number(values.port);
const app = launch({
	profile,
	origin: stack.origin,
	port,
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

try {
	const target = await pageTarget(port, 90_000);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Runtime.enable");
	await c.send("Page.enable");
	await c.send("Page.addScriptToEvaluateOnNewDocument", {
		source: VISIBLE_PATCH,
	});
	await c.send("Page.reload");
	// A reload that lands while the loading page is still redirecting can leave it there: navigate by hand then.
	await delay(8000);
	if (
		!(await c.eval<string>(`location.href`).catch(() => "")).startsWith(
			stack.origin,
		)
	)
		await c.send("Page.navigate", { url: stack.origin });
	await c.send("Fetch.enable", {
		patterns: [{ urlPattern: "*api/github/repositories*" }],
	});
	c.on("Fetch.requestPaused", (p) => {
		void c
			.send("Fetch.fulfillRequest", {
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
						installationUrl:
							"https://github.com/apps/ytimesy/installations/new",
					}),
				).toString("base64"),
			})
			.catch(() => undefined);
	});
	await waitFor(c, COMPOSER, 90_000);
	for (let i = 0; i < 120; i++) {
		const ok = await c
			.eval<boolean>(
				`window.ytimesyDesktop.chats.list().then(r => r.available)`,
			)
			.catch(() => false);
		if (ok) break;
		await delay(500);
	}

	// ---- the import
	let shown = await waitFor(
		c,
		`${DIALOG}?.textContent.includes('Sessions detected')`,
		30_000,
	);
	if (!shown) {
		await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
		shown = await waitFor(
			c,
			`${DIALOG}?.textContent.includes('Sessions detected')`,
			30_000,
		);
	}
	await waitFor(c, `${DIALOG}?.querySelector('[data-primary]')`, 60_000);
	const importStart = Date.now();
	await c.eval(`${DIALOG}.querySelector('[data-primary]').click()`, false);
	for (;;) {
		await delay(300);
		const status = await c
			.eval<{ phase: string; loading: number }>(`${API}.importStatus()`)
			.catch(() => null);
		if (
			status &&
			status.phase === "idle" &&
			status.loading === 0 &&
			Date.now() - importStart > 2000
		)
			break;
		if (Date.now() - importStart > 300_000) break;
	}
	notes.importMs = Date.now() - importStart;
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	await delay(1500);
	const entries = await c.eval<
		{ id: string; title: string | null; imported?: unknown; branch?: string }[]
	>(`window.ytimesyDesktop.chats.list().then(r => r.chats)`);
	notes.importedChats = entries.filter((e) => e.imported).length;
	notes.entriesWithBranch = entries.filter((e) => e.branch).length;
	notes.sidebarRows = await c.eval<number>(
		`document.querySelectorAll('#project-sidebar .sidebar-chat-row[data-chat-id]').length`,
		false,
	);
	await shot(c, "00-before-search");

	// ---- opening: the icon, then the shortcut
	notes.fieldClosedAtStart = await c.eval<boolean>(`!${FIELD}`, false);
	// This profile may start with the sidebar closed: open it (Cmd+B) before the click.
	const toggleShown = `(() => { const b = document.querySelector('.sidebar-search-toggle'); const r = b?.getBoundingClientRect(); return Boolean(b && r && r.width > 0 && r.x >= 0 && b.checkVisibility()); })()`;
	if (!(await c.eval<boolean>(toggleShown, false))) {
		await c.eval(
			`(document.querySelector('.left-sidebar-toggle') ?? document.querySelector('.sidebar-brand-toggle'))?.click()`,
			false,
		);
		await waitFor(c, toggleShown, 5000);
		await delay(500);
	}
	notes.sidebarWasOpen = true;
	// A real pointer click on the icon.
	const box = await c.eval<{ x: number; y: number }>(
		`(() => { const r = document.querySelector('.sidebar-search-toggle').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
		false,
	);
	for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
		await c.send("Input.dispatchMouseEvent", {
			type,
			x: box.x,
			y: box.y,
			button: "left",
			clickCount: 1,
		});
	await waitFor(c, FIELD, 3000);
	await delay(300);
	notes.openedByIcon = {
		field: await c.eval<boolean>(`Boolean(${FIELD})`, false),
		focused: (await read(c)).focusInField,
		role: await c.eval<string | null>(
			`document.querySelector('.sidebar-search')?.getAttribute('role')`,
			false,
		),
		label: await c.eval<string | null>(
			`${FIELD}?.getAttribute('aria-label')`,
			false,
		),
		placeholder: await c.eval<string | null>(
			`${FIELD}?.getAttribute('placeholder')`,
			false,
		),
	};
	await shot(c, "01-open-empty");
	// Escape on an empty field closes it and returns to the icon.
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	await delay(200);
	notes.escapeClosesEmpty = {
		closed: await c.eval<boolean>(`!${FIELD}`, false),
		focusOnToggle: await c.eval<boolean>(
			`document.activeElement === document.querySelector('.sidebar-search-toggle')`,
			false,
		),
	};
	// Cmd+Shift+F opens and focuses it from the page.
	await c.eval(`document.activeElement?.blur?.()`, false);
	await press(c, { key: "F", code: "KeyF", vk: 70, modifiers: 12 });
	notes.shortcutOpens = await waitFor(
		c,
		`${FIELD} && document.activeElement === ${FIELD}`,
		3000,
	);
	// The command palette still opens on Cmd+K.
	await press(c, { key: "k", code: "KeyK", vk: 75, modifiers: 4 });
	notes.paletteStillOpens = await waitFor(
		c,
		`document.querySelector('.command-palette')`,
		3000,
	);
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	await delay(300);
	await c.eval(
		`(${FIELD} ?? document.querySelector('.sidebar-search-toggle'))?.click?.()`,
		false,
	);
	await waitFor(c, FIELD, 3000);

	// ---- a title query
	const title = await search(c, "login redirect");
	notes.titleQuery = title;
	await shot(c, "02-title-query");

	// ---- a project query (project name only appears in the folder's name)
	const project = await search(c, "billing");
	notes.projectQuery = project;
	await shot(c, "03-project-query");

	// ---- a Settled match (a very old session's title)
	const settled = await search(c, "quokka");
	notes.settledQuery = settled;
	await shot(c, "04-settled-query");

	// ---- a body-text query (the local text index)
	const bodyStart = Date.now();
	await c.eval(`${FIELD}.focus()`, false);
	await clearField(c);
	await typeText(c, BODY_WORD, 25);
	let body = await read(c);
	for (let i = 0; i < 100 && !(body.count > 0); i++) {
		await delay(150);
		body = await read(c);
	}
	notes.bodyQuery = { ...body, firstResultAfterMs: Date.now() - bodyStart };
	await delay(500);
	notes.bodyQuery = {
		...(await read(c)),
		firstResultAfterMs: Date.now() - bodyStart,
	};
	await shot(c, "05-body-query");

	// ---- the empty state
	const empty = await search(c, "nothingmatchesthis");
	notes.emptyQuery = empty;
	await shot(c, "06-empty");

	// ---- Escape clears the text, the list returns, Escape again closes
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	await delay(300);
	const cleared = await read(c);
	notes.escapeClears = {
		field: cleared.field,
		searching: cleared.searching,
		rowsBack: await c.eval<number>(
			`document.querySelectorAll('#project-sidebar .sidebar-chat-row[data-chat-id]').length`,
			false,
		),
	};
	await shot(c, "07-after-escape");
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	await delay(300);
	notes.escapeAgainCloses = await c.eval<boolean>(`!${FIELD}`, false);

	// ---- the icon, with the sidebar open now: a real pointer click opens and focuses the field
	{
		const rect = await c.eval<{ x: number; y: number }>(
			`(() => { const r = document.querySelector('.sidebar-search-toggle').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
			false,
		);
		for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
			await c.send("Input.dispatchMouseEvent", {
				type,
				x: rect.x,
				y: rect.y,
				button: "left",
				clickCount: 1,
			});
		const opened = await waitFor(c, FIELD, 3000);
		await delay(300);
		notes.iconClickOpens = { opened, focused: (await read(c)).focusInField };
		await press(c, { key: "Escape", code: "Escape", vk: 27 });
		await delay(300);
		notes.iconEscapeBackToToggle = await c.eval<boolean>(
			`!${FIELD} && document.activeElement === document.querySelector('.sidebar-search-toggle')`,
			false,
		);
	}

	// ---- keyboard: type, Down, Enter opens the second result; the query stays
	await press(c, { key: "F", code: "KeyF", vk: 70, modifiers: 12 });
	await waitFor(c, FIELD, 3000);
	await delay(300);
	const keyed = await search(c, "invoice export");
	await press(c, { key: "ArrowDown", code: "ArrowDown", vk: 40 });
	await delay(250);
	const afterDown = await read(c);
	const second = await c.eval<string | null>(
		`document.querySelectorAll('#sidebar-search-results .sidebar-chat-row[data-chat-id]')[1]?.getAttribute('data-chat-id') ?? null`,
		false,
	);
	await press(c, { key: "Enter", code: "Enter", vk: 13 });
	await waitFor(
		c,
		`document.querySelector('#project-sidebar .sidebar-chat-row[data-selected=true]')?.getAttribute('data-chat-id') === ${JSON.stringify(second)}`,
		8000,
	);
	await delay(1200);
	const afterEnter = await read(c);
	notes.keyboardOpen = {
		first: keyed.titles[0],
		activeAfterDown: afterDown.active,
		activeDescendant: afterDown.activeDescendant,
		secondResult: second,
		selectedAfterEnter: afterEnter.selected,
		opened: afterEnter.selected === second,
		queryKept: afterEnter.field,
		stillSearching: afterEnter.searching,
		selectedRowStillShown: afterEnter.selected
			? await c.eval<boolean>(
					`Boolean(document.querySelector('#sidebar-search-results .sidebar-chat-row[data-selected=true]'))`,
					false,
				)
			: false,
	};
	await shot(c, "08-keyboard-open");
	// Enter on a fresh query opens the TOP result.
	const top = await search(c, "dark mode");
	await press(c, { key: "Enter", code: "Enter", vk: 13 });
	const topId = await c.eval<string | null>(
		`document.querySelector('#sidebar-search-results .sidebar-chat-row[data-chat-id]')?.getAttribute('data-chat-id') ?? null`,
		false,
	);
	await waitFor(
		c,
		`document.querySelector('#project-sidebar .sidebar-chat-row[data-selected=true]')?.getAttribute('data-chat-id') === ${JSON.stringify(topId)}`,
		8000,
	);
	notes.enterOpensTop = {
		title: top.titles[0],
		opened: (await read(c)).selected === topId,
	};

	// ---- typing lag with the whole list behind the field
	await c.eval(
		`(() => {
			window.__lag = []; window.__lat = []; window.__t0 = null;
			new PerformanceObserver((list) => {
				for (const e of list.getEntries()) if (e.name === 'input' || e.name === 'keydown') window.__lag.push(e.duration);
			}).observe({ type: 'event', durationThreshold: 16, buffered: false });
			window.__longTasks = 0;
			new PerformanceObserver((list) => { window.__longTasks += list.getEntries().length; }).observe({ entryTypes: ['longtask'] });
			const field = document.querySelector('.sidebar-search-input');
			field.addEventListener('input', () => { window.__t0 = performance.now(); }, true);
			new MutationObserver(() => {
				if (window.__t0 === null) return;
				const t0 = window.__t0; window.__t0 = null;
				requestAnimationFrame(() => window.__lat.push(performance.now() - t0));
			}).observe(document.querySelector('#sidebar-search-results'), { childList: true, subtree: true });
		})()`,
		false,
	);
	await c.eval(`${FIELD}.focus()`, false);
	await clearField(c);
	const lagWords = [
		"the",
		"slow",
		"checkout",
		"query",
		"retry",
		"policy",
		"invoice",
		"schema",
	];
	const roundTrip: number[] = [];
	let typed = 0;
	for (let round = 0; round < 3; round++) {
		for (const word of lagWords) {
			for (const ch of word) {
				const started = performance.now();
				await c.send("Input.insertText", { text: ch });
				await c.eval(
					`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`,
				);
				roundTrip.push(performance.now() - started);
				typed++;
				// Slower than the debounce for the last letter, so the list renders after it.
				await delay(ch === word[word.length - 1] ? 220 : 70);
			}
			await clearField(c);
			await delay(120);
		}
	}
	const lag = await c.eval<number[]>(`window.__lag`, false);
	const lat = await c.eval<number[]>(`window.__lat`, false);
	const padded = [...lag, ...Array(Math.max(0, typed - lag.length)).fill(0)];
	notes.typing = {
		keystrokes: typed,
		eventTimingInputOver16ms: lag.length,
		eventTimingP95: Math.round(pct(padded, 0.95)),
		eventTimingMax: Math.round(Math.max(0, ...lag)),
		cdpRoundTripToPaint: summary(roundTrip),
		queryToResultsPainted: summary(lat.length ? lat : [0]),
		longTasks: await c.eval<number>(`window.__longTasks`, false),
		rowsInList: notes.sidebarRows,
	};
	await clearField(c);
	const restoreStart = performance.now();
	await waitFor(c, `!${RESULTS}?.hasAttribute('data-searching')`, 3000);
	notes.listRestoredMs = Math.round(performance.now() - restoreStart);
	await shot(c, "09-after-typing");
	writeFileSync(
		join(out, "search-proof-app.json"),
		JSON.stringify(notes, null, 2),
	);
	console.log(JSON.stringify(notes, null, 2));
	c.close();
} finally {
	await app.quit();
	fixture.cleanup();
}

// ---- the same field in a plain browser on the web build (own port; the stack's seeded user)
const chromeCandidates = [
	values.chrome,
	process.env.CHROME_PATH,
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
];
const chrome = chromeCandidates.find((p) => p && existsSync(p));
if (!chrome) throw new Error("Chrome not found: pass --chrome");
const browser = await chromium.launch({
	executablePath: chrome,
	headless: true,
});
const web: Record<string, unknown> = {};
try {
	const context = await browser.newContext({
		viewport: { width: 1440, height: 900 },
	});
	await context.addCookies([
		{
			name: "better-auth.session_token",
			value: stack.cookie,
			url: stack.origin,
			httpOnly: true,
		},
	]);
	const page = await context.newPage();
	await page.goto(stack.origin);
	await page.waitForSelector(
		"#project-sidebar .sidebar-chat-row[data-chat-id]",
		{
			timeout: 60_000,
		},
	);
	await page.waitForTimeout(1500);
	web.rowsBefore = await page
		.locator("#project-sidebar .sidebar-chat-row[data-chat-id]")
		.count();
	// The sidebar may start closed on the web at this size: the shortcut opens it and the field.
	await page.keyboard.press("Meta+Shift+F");
	await page.locator(".sidebar-search-input").waitFor();
	await page.waitForTimeout(400);
	web.fieldFocused = await page.evaluate(
		`document.activeElement === document.querySelector('.sidebar-search-input')`,
	);
	await page.keyboard.type("Thread 2", { delay: 25 });
	await page.waitForSelector("#sidebar-search-results[data-searching]");
	await page.waitForTimeout(400);
	web.titleQuery = await page.evaluate(READ);
	await page.screenshot({ path: join(shots, "web-01-title.png") });
	// the project's label, read from a row
	const projectName = await page.evaluate<string>(
		`document.querySelector('#project-sidebar .sidebar-chat-meta-project')?.textContent?.trim() ?? ''`,
	);
	web.projectName = projectName;
	await page.locator(".sidebar-search-input").fill("");
	await page.keyboard.type(
		projectName.slice(0, Math.max(3, projectName.length - 1)),
		{ delay: 25 },
	);
	await page.waitForTimeout(500);
	web.projectQuery = await page.evaluate(READ);
	await page.screenshot({ path: join(shots, "web-02-project.png") });
	await page.locator(".sidebar-search-input").fill("");
	await page.keyboard.type("zzzznothing", { delay: 25 });
	await page.waitForTimeout(500);
	web.emptyQuery = await page.evaluate(READ);
	web.bodySearchOffered = await page.evaluate(
		`Boolean(window.ytimesyDesktop?.chats?.search)`,
	);
	await page.screenshot({ path: join(shots, "web-03-empty.png") });
	await page.keyboard.press("Escape");
	await page.waitForTimeout(300);
	web.afterEscape = await page.evaluate(READ);
	await page.keyboard.press("Escape");
	await page.waitForTimeout(300);
	web.closed = await page.evaluate(
		`!document.querySelector('.sidebar-search-input')`,
	);
	writeFileSync(
		join(out, "search-proof-web.json"),
		JSON.stringify(web, null, 2),
	);
	console.log(JSON.stringify({ web }, null, 2));
} finally {
	await browser.close();
}
process.exit(0);
