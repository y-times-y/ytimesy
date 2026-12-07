// What the page paints when a thread is clicked in the sidebar, frame by frame, in the real
// desktop app (hidden window, throwaway profile and database, a fixture HOME of fake coding
// sessions that become many folder groups; never your real sessions):
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/switch-paint-proof.ts --out <dir> [--sessions 140] [--port 19471]
//
// Needs stack.ts (run with YTIMESY_USER_NEW_CHATS_PER_MINUTE raised) and
// `measure.ts --tests setup` in the same --out. A requestAnimationFrame sampler records the
// header title, whether the transcript scroller exists, its scrollTop/scrollHeight, the first
// visible row, the composer dock's position, and the new-chat welcome layout; PerformanceObserver
// records long tasks and layout shifts. Per switch it reports: frames with wrong content (the
// header reading "New session" or empty, no scroller, the empty welcome layout), the time until
// the clicked thread's title shows, long-task time in the next second, layout shift, and scroll
// jumps after the transcript first shows. Every thread is clicked twice (the second is cached).
// Page evaluation and real mouse events over CDP only; never the screen.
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
		sessions: { type: "string", default: "140" },
		port: { type: "string", default: "19471" },
		/** The Threads arrangement to record in: status (the default) or project. */
		view: { type: "string", default: "status" },
		/** Also record a CPU profile of the cached switches and report the heaviest functions. */
		cpu: { type: "boolean", default: false },
		/** Where the JSON report goes. */
		report: { type: "string" },
	},
});
if (!values.out) throw new Error("--out is required");
const out = resolve(values.out);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	modelUrl: string;
};
const SESSIONS = Number(values.sessions);
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"]')`;

// ---- the fixture: sessions across twelve folders, one with a long transcript
const fixture = createAgentFixtureHome();
const base = join(fixture.home, "..");
const NAMES = Array.from({ length: 12 }, (_, i) => `folder-${i + 1}`);
for (const name of NAMES)
	mkdirSync(join(base, "code", name), { recursive: true });
function claudeSession(i: number, cwd: string, title: string, long = false) {
	const records = JSON.parse(
		JSON.stringify(claude21Records(cwd))
			.replaceAll("fix the parser please", title)
			.replaceAll("Parser fix", title),
	) as { sessionId?: string; type?: string }[];
	for (const record of records)
		if (record.sessionId) record.sessionId = `paint-${i}`;
	if (long) {
		const more: unknown[] = [];
		const user = records.find((r) => r.type === "user");
		const assistant = records.find((r) => r.type === "assistant");
		for (let n = 0; n < 150 && user && assistant; n++) {
			more.push(
				JSON.parse(JSON.stringify(user)),
				JSON.parse(JSON.stringify(assistant)),
			);
		}
		records.push(...(more as typeof records));
	}
	const file = claudeFile(fixture.home, cwd, `paint-${i}`);
	writeJsonl(file, records);
	setMtime(file, Date.now() - (i + 1) * 3_600_000);
}
for (let i = 0; i < SESSIONS; i++) {
	const name = NAMES[i % NAMES.length] as string;
	claudeSession(
		i,
		join(base, "code", name),
		`Paint thread ${i + 1} in ${name}`,
		i === 5,
	);
}

const profile = join(out, "profile-switch-paint");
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

/** Installed in the page: the frame sampler and the observers. */
const RECORDER = `(() => {
	if (window.__paint) return;
	const P = (window.__paint = { log: [], longtasks: [], shifts: [], t0: 0, last: '' });
	new PerformanceObserver((l) => { for (const e of l.getEntries()) P.longtasks.push([Math.round(e.startTime), Math.round(e.duration)]); }).observe({ type: 'longtask' });
	new PerformanceObserver((l) => { for (const e of l.getEntries()) P.shifts.push([Math.round(e.startTime), +e.value.toFixed(4)]); }).observe({ type: 'layout-shift' });
	const scroller = () => {
		let best = null, size = 0;
		for (const e of document.querySelectorAll('.welcome-panel *')) {
			const cs = getComputedStyle(e);
			if (cs.visibility !== 'hidden' && (cs.overflowY === 'auto' || cs.overflowY === 'scroll') && e.scrollHeight > e.clientHeight + 50 && e.scrollHeight > size) { best = e; size = e.scrollHeight; }
		}
		return best;
	};
	const sample = () => {
		const s = scroller();
		const panel = document.querySelector('.welcome-panel');
		const dock = document.querySelector('.session-dock');
		const title = (document.querySelector('.session-title')?.textContent || '').trim().slice(0, 40);
		let first = '';
		if (s) {
			const top = s.getBoundingClientRect().top;
			const row = [...s.querySelectorAll('p,li,h1,h2,h3,pre')].find((e) => { const r = e.getBoundingClientRect(); return r.bottom > top + 10 && r.height > 0; });
			first = (row?.textContent || '').slice(0, 20);
		}
		const state = [title, panel?.getAttribute('data-layout') || '-', s ? 'scroller' : 'no-scroller', s ? Math.round(s.scrollTop) : -1, s ? s.scrollHeight : -1, first, dock ? Math.round(dock.getBoundingClientRect().top) : -1].join('|');
		if (state !== P.last) { P.log.push([Math.round(performance.now()), state]); P.last = state; }
		requestAnimationFrame(sample);
	};
	requestAnimationFrame(sample);
})()`;

type Frame = [number, string];
function analyse(
	frames: Frame[],
	clickAt: number,
	target: string,
	longtasks: [number, number][],
	shifts: [number, number][],
) {
	const after = frames.filter(([t]) => t >= clickAt - 20);
	const parsed = after.map(([t, s]) => {
		const [title, layout, scroller, top, height, first, dock] = s.split("|");
		return {
			t,
			title,
			layout,
			scroller,
			top: Number(top),
			height: Number(height),
			first,
			dock: Number(dock),
		};
	});
	const shown = parsed.find((f) => f.title.startsWith(target.slice(0, 14)));
	const shownAt = shown ? Math.round(shown.t - clickAt) : null;
	// A frame is wrong when it is on screen between the click and the target's title showing
	// with a title that is not a real thread's ("New session"/empty) or the empty welcome layout,
	// or after it with no scroller while the thread is not an empty chat.
	const wrongFrames = parsed.filter(
		(f) =>
			f.title === "New session" ||
			f.title === "" ||
			f.layout === "empty" ||
			(shown && f.t >= shown.t && f.scroller === "no-scroller" && false),
	).length;
	const blankScroller = parsed.filter(
		(f) => f.scroller === "no-scroller" && f.title !== "",
	).length;
	// Scroll jumps once the transcript shows: later frames whose scrollTop moves.
	const firstScroll = parsed.find(
		(f) => f.scroller === "scroller" && f.title.startsWith(target.slice(0, 14)),
	);
	const jumps = firstScroll
		? parsed.filter(
				(f) =>
					f.t > firstScroll.t &&
					f.scroller === "scroller" &&
					f.title.startsWith(target.slice(0, 14)) &&
					Math.abs(f.top - firstScroll.top) > 4,
			).length
		: 0;
	const lt = longtasks.filter(
		([t]) => t >= clickAt - 50 && t <= clickAt + 1_000,
	);
	const cls = shifts
		.filter(([t]) => t >= clickAt - 50 && t <= clickAt + 1_000)
		.reduce((a, [, v]) => a + v, 0);
	const stateChanges = parsed.length;
	return {
		shownAfterMs: shownAt,
		wrongFrames,
		blankScrollerFrames: blankScroller,
		scrollJumps: jumps,
		longTaskMs: lt.reduce((a, [, d]) => a + d, 0),
		longTasks: lt.length,
		layoutShift: +cls.toFixed(4),
		stateChanges,
	};
}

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
const report: Record<string, unknown> = {};
try {
	const target = await pageTarget(Number(values.port), 90_000);
	c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Network.enable");
	await c.send("Runtime.enable");
	await c.send("Page.enable");
	await c.send("Emulation.setDeviceMetricsOverride", {
		width: 1440,
		height: 900,
		deviceScaleFactor: 1,
		mobile: false,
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
			status.imported >= SESSIONS &&
			status.loading === 0
		)
			break;
		if (Date.now() - started > 600_000) throw new Error("import too slow");
		await delay(1000);
	}
	await c.eval(
		`(() => { const b = document.querySelector('.left-sidebar-toggle'); if (document.documentElement.dataset.sidebar !== 'open') b?.click(); })()`,
		false,
	);
	await waitFor(
		c,
		`document.querySelectorAll('.sidebar-threads-section .sidebar-chat-row').length > 5`,
		60_000,
	);
	if (values.view === "project") {
		await c.eval(
			`localStorage.setItem('ytimesy-sidebar-view', JSON.stringify({ groupBy: 'project', threadSort: 'activity', projectSort: 'activity' }))`,
			false,
		);
		await c.send("Page.reload");
		await waitFor(
			c,
			`document.querySelectorAll('.sidebar-threads-section .sidebar-chat-row').length > 5`,
			90_000,
		);
	}
	for (let i = 0; i < 60; i++) {
		await c.eval(
			`document.querySelectorAll('.sidebar-threads-section .sidebar-settled-toggle[aria-expanded="false"]').forEach(b => b.click())`,
			false,
		);
		const n = await c.eval<number>(
			`document.querySelectorAll('.sidebar-chat-row').length`,
			false,
		);
		if (n >= SESSIONS) break;
		await delay(1000);
	}
	await delay(1500);
	report.rows = await c.eval<number>(
		`document.querySelectorAll('.sidebar-chat-row').length`,
		false,
	);
	report.groups = await c.eval<number>(
		`document.querySelectorAll('.sidebar-thread-group').length`,
		false,
	);

	// The titles to click: cloud threads of the seeded project, the imported long one, imported rows.
	const titles = await c.eval<string[]>(
		`[...document.querySelectorAll('.sidebar-chat-row .sidebar-chat-title')].map(e => e.textContent)`,
		false,
	);
	const pick = (re: RegExp, n: number) =>
		titles.filter((t) => re.test(t)).slice(0, n);
	const sequence = [
		...pick(/^Thread \d+$/, 4),
		...pick(/^Long thread$/, 1),
		...pick(/^Paint thread 6 in /, 1),
		...pick(/^Paint thread (1|2|3|4|7|8|9) in /, 6),
	];
	report.sequence = sequence;
	await c.eval(RECORDER, false);

	async function click(title: string) {
		const rect = await c!.eval<{ x: number; y: number } | null>(
			`(() => { const rows = [...document.querySelectorAll('.sidebar-chat-row')]; const row = rows.find(r => r.querySelector('.sidebar-chat-title')?.textContent === ${JSON.stringify(title)}); const b = row?.querySelector('button.sidebar-chat'); if (!b) return null; b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
			false,
		);
		if (!rect) return null;
		await delay(150);
		const at = await c!.eval<number>(`performance.now()`, false);
		const p = { x: rect.x, y: rect.y, button: "left", clickCount: 1 };
		await c!.send("Input.dispatchMouseEvent", { type: "mousePressed", ...p });
		await c!.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...p });
		return at;
	}
	if (values.cpu) {
		await c.send("Profiler.enable");
		await c.send("Profiler.setSamplingInterval", { interval: 200 });
	}
	const rounds: { title: string; pass: string }[] = [];
	for (const pass of ["first", "cached"])
		for (const title of sequence) rounds.push({ title, pass });
	const results: Record<string, unknown>[] = [];
	for (const { title, pass } of rounds) {
		await c.eval(
			`window.__paint.log.length = 0; window.__paint.last = ''; window.__paint.longtasks.length = 0; window.__paint.shifts.length = 0;`,
			false,
		);
		if (values.cpu && pass === "cached") await c.send("Profiler.start");
		const clickAt = await click(title);
		if (clickAt === null) continue;
		await delay(1600);
		if (values.cpu && pass === "cached") {
			const { profile } = await c.send("Profiler.stop");
			const self = new Map<string, number>();
			const nodes = new Map<
				number,
				{ callFrame: { functionName: string; url: string; lineNumber: number } }
			>();
			for (const n of profile.nodes) nodes.set(n.id, n);
			profile.samples.forEach((id: number, i: number) => {
				const n = nodes.get(id);
				if (!n) return;
				const key = `${n.callFrame.functionName || "(anon)"} ${String(n.callFrame.url).split("/").slice(-1)[0]}:${n.callFrame.lineNumber}`;
				self.set(
					key,
					(self.get(key) ?? 0) + (profile.timeDeltas[i] ?? 0) / 1000,
				);
			});
			const cpuTop = (report.cpuTop ??= {}) as Record<string, number>;
			for (const [k, v] of self) cpuTop[k] = (cpuTop[k] ?? 0) + v;
		}
		const data = await c.eval<{
			log: Frame[];
			longtasks: [number, number][];
			shifts: [number, number][];
		}>(`window.__paint`, false);
		results.push({
			title: title.slice(0, 28),
			pass,
			...analyse(data.log, clickAt, title, data.longtasks, data.shifts),
		});
		if (
			title.startsWith("Paint thread") &&
			pass === "first" &&
			!report.sampleFrames
		) {
			report.sampleFrames = data.log
				.slice(0, 14)
				.map(([t, s]) => `${Math.round(t - clickAt)}ms ${s}`);
			report.sampleShifts = data.shifts.map(
				([t, v]) => `${Math.round(t - clickAt)}ms ${v}`,
			);
		}
	}
	report.switches = results;
	if (report.cpuTop)
		report.cpuTop = Object.fromEntries(
			Object.entries(report.cpuTop as Record<string, number>)
				.filter(([k]) => !k.startsWith("(idle)") && !k.startsWith("(program)"))
				.sort((a, b) => b[1] - a[1])
				.slice(0, 18)
				.map(([k, v]) => [k, Math.round(v)]),
		);
	const sum = (pass: string, key: string) =>
		results
			.filter((r) => r.pass === pass)
			.reduce((a, r) => a + Number(r[key] ?? 0), 0);
	const count = (pass: string) => results.filter((r) => r.pass === pass).length;
	for (const pass of ["first", "cached"])
		report[`${pass}Summary`] = {
			switches: count(pass),
			wrongFrames: sum(pass, "wrongFrames"),
			blankScrollerFrames: sum(pass, "blankScrollerFrames"),
			scrollJumps: sum(pass, "scrollJumps"),
			longTaskMsAvg: Math.round(
				sum(pass, "longTaskMs") / Math.max(1, count(pass)),
			),
			layoutShiftSum: +sum(pass, "layoutShift").toFixed(4),
			shownAfterMsAvg: Math.round(
				sum(pass, "shownAfterMs") / Math.max(1, count(pass)),
			),
		};
	const text = JSON.stringify(report, null, 2);
	if (values.report) {
		mkdirSync(resolve(values.report, ".."), { recursive: true });
		writeFileSync(resolve(values.report), text);
	}
	console.log(text);
} finally {
	c?.close();
	app.kill();
	fixture.cleanup();
}
