// ADEMark-style measurements of the packaged desktop app. See README.md.
//
//   node --import tsx scripts/ademark/measure.ts --out <dir> --tests setup,cold,relaunch,...
//
// Needs the stack (stack.ts) running with the same --out, and the packaged app
// (cd packages/desktop && pnpm dist:dir). Tests that spend real Claude plan
// usage (tokens-claude, bare-cli) refuse to run without --allow-model.
import { execFileSync } from "node:child_process";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
	APP,
	Cdp,
	clearAppCaches,
	copyProfile,
	cpuSeconds,
	footprint,
	kindOf,
	type Launched,
	launch,
	now,
	pageTarget,
	stats,
	tree,
} from "./lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		tests: { type: "string", default: "" },
		runs: { type: "string", default: "7" },
		"memory-runs": { type: "string", default: "3" },
		"allow-model": { type: "boolean", default: false },
		port: { type: "string", default: "19400" },
	},
});
if (!values.out) throw new Error("--out <dir> is required (same as stack.ts)");
const out = resolve(values.out);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	cookie: string;
	modelUrl: string;
	threads: string[];
	long: string;
	requestLog: string;
};
const RUNS = Number(values.runs);
const MEM_RUNS = Number(values["memory-runs"]);
const home = join(out, "home");
const repo = join(home, "code", "parser");
const baseProfile = join(out, "profile-base");
const runProfile = join(out, "profile-run");
let portCounter = Number(values.port);
const nextPort = () => portCounter++;
const results: Record<string, unknown> = existsSync(join(out, "results.json"))
	? JSON.parse(readFileSync(join(out, "results.json"), "utf8"))
	: {};
const save = (name: string, data: unknown) => {
	results[name] = data;
	writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 2));
	console.log(`RESULT ${name} ${JSON.stringify(data)}`);
};
const ENTER = { code: "Enter", key: "Enter", vk: 13 };

// ---- app helpers --------------------------------------------------------------
async function open(input: { fresh?: boolean; coldCaches?: boolean } = {}) {
	if (input.fresh !== false) copyProfile(baseProfile, runProfile);
	if (input.coldCaches) clearAppCaches(runProfile);
	const port = nextPort();
	const app = launch({
		profile: runProfile,
		origin: stack.origin,
		port,
		home,
		modelUrl: stack.modelUrl,
	});
	return { app, port };
}
async function attach(port: number) {
	// A loaded machine is slow to open its first page: ADEMARK_ATTACH_MS widens the wait.
	const t = await pageTarget(
		port,
		Number(process.env.ADEMARK_ATTACH_MS ?? 90_000),
	);
	const c = await Cdp.connect(t.webSocketDebuggerUrl);
	return c;
}
async function waitFor(
	c: Cdp,
	expression: string,
	timeoutMs = 30_000,
	stepMs = 25,
) {
	const end = Date.now() + timeoutMs;
	for (;;) {
		try {
			if (await c.eval<boolean>(`Boolean(${expression})`, false)) return;
		} catch {
			// page navigating
		}
		if (Date.now() > end) {
			const seen = await c
				.eval<string>(
					`location.href + ' :: ' + document.body.innerText.slice(0, 700)`,
					false,
				)
				.catch(() => "?");
			throw new Error(
				`timeout waiting for ${expression.slice(0, 120)}\n${seen}`,
			);
		}
		await delay(stepMs);
	}
}
async function quit(app: Launched, c?: Cdp) {
	try {
		c?.close();
	} catch {
		/* closed */
	}
	await app.quit();
	await delay(300);
}
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"]')`;
/** Focus the composer and type one real key; true once the page shows it. */
async function composerAccepts(c: Cdp) {
	const ok = await c
		.eval<boolean>(
			`(() => { const t = ${COMPOSER}; if (!t) return false; t.focus(); return document.activeElement === t; })()`,
			false,
		)
		.catch(() => false);
	if (!ok) return false;
	await c.send("Input.dispatchKeyEvent", {
		type: "keyDown",
		key: "x",
		code: "KeyX",
		text: "x",
		windowsVirtualKeyCode: 88,
	});
	await c.send("Input.dispatchKeyEvent", {
		type: "keyUp",
		key: "x",
		code: "KeyX",
		windowsVirtualKeyCode: 88,
	});
	const at = now();
	const typed = await c
		.eval<boolean>(`(${COMPOSER})?.value?.includes('x') ?? false`, false)
		.catch(() => false);
	if (!typed) return false;
	// The key must survive hydration: look again after a pause that is not counted.
	await delay(1200);
	const kept = await c
		.eval<boolean>(`(${COMPOSER})?.value?.includes('x') ?? false`, false)
		.catch(() => false);
	if (!kept) return false;
	lastAccept = at;
	return true;
}
let lastAccept = 0;
async function clearComposer(c: Cdp) {
	await c.eval(
		`(() => { const t = ${COMPOSER}; if (!t) return; const s = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set; s.call(t,''); t.dispatchEvent(new Event('input',{bubbles:true})); })()`,
		false,
	);
}
async function clickText(
	c: Cdp,
	selector: string,
	text: string,
	scope = "document",
) {
	const ok = await c.eval<boolean>(
		`(() => { const el = [...${scope}.querySelectorAll(${JSON.stringify(selector)})].find(e => (e.textContent||'').trim().includes(${JSON.stringify(text)})); if (!el) return false; el.click(); return true; })()`,
		false,
	);
	if (!ok) throw new Error(`no ${selector} with text ${text}`);
}
async function typeText(c: Cdp, text: string) {
	await c.send("Input.insertText", { text });
}
async function press(
	c: Cdp,
	opts: { key: string; code: string; vk: number; modifiers?: number },
) {
	await c.send("Input.dispatchKeyEvent", {
		type: "rawKeyDown",
		key: opts.key,
		code: opts.code,
		windowsVirtualKeyCode: opts.vk,
		modifiers: opts.modifiers ?? 0,
	});
	await c.send("Input.dispatchKeyEvent", {
		type: "keyUp",
		key: opts.key,
		code: opts.code,
		windowsVirtualKeyCode: opts.vk,
		modifiers: opts.modifiers ?? 0,
	});
}
/** Shift+Cmd+O: the web app's new-thread shortcut, as a real key event. */
const newThreadKey = (c: Cdp) =>
	press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 4 | 8 });
/** Pick "This computer" and its first model in the new-chat composer (not timed). */
async function chooseLocal(c: Cdp) {
	await waitFor(
		c,
		`document.querySelector('[data-kind=where-it-runs]')`,
		30_000,
	);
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
}
async function startLocalChat(c: Cdp, text: string) {
	await newThreadKey(c);
	await waitFor(
		c,
		`document.querySelector('textarea[placeholder^="What would you like"]')`,
		30_000,
	);
	await chooseLocal(c);
	await c.eval(`${COMPOSER}.focus()`, false);
	await typeText(c, text);
	await submit(c);
}
/** Enter, retried (at most twice) when the page did not leave the new-chat composer: a lost Enter is the driver's, not the app's. */
async function submit(c: Cdp, onRetry?: () => Promise<void>) {
	for (let attempt = 0; attempt < 3; attempt++) {
		await delay(400);
		await c.eval(`${COMPOSER}?.focus()`, false);
		await press(c, ENTER);
		const end = Date.now() + 6000;
		while (Date.now() < end) {
			const left = await c
				.eval<boolean>(
					`!document.querySelector('textarea[placeholder^="What would you like"]')`,
					false,
				)
				.catch(() => false);
			if (left) return;
			await delay(100);
		}
		await onRetry?.();
	}
}
async function dismissPrivacy(c: Cdp) {
	await c
		.eval(
			`(() => { const b=[...document.querySelectorAll('button')].find(e=>e.textContent.trim()==='Continue'); if (b) b.click(); })()`,
			false,
		)
		.catch(() => undefined);
}

// ---- setup --------------------------------------------------------------------
async function setup() {
	mkdirSync(join(repo), { recursive: true });
	const g = (...a: string[]) =>
		execFileSync("git", a, {
			cwd: repo,
			stdio: "ignore",
			env: {
				...process.env,
				HOME: home,
				GIT_AUTHOR_NAME: "A",
				GIT_AUTHOR_EMAIL: "a@b.c",
				GIT_COMMITTER_NAME: "A",
				GIT_COMMITTER_EMAIL: "a@b.c",
			},
		});
	if (!existsSync(join(repo, ".git"))) {
		g("init", "--quiet", "-b", "main");
		writeFileSync(join(repo, "README.md"), "# parser\n");
		writeFileSync(join(repo, "sum.js"), "exports.sum = (a, b) => a - b;\n");
		writeFileSync(
			join(repo, "sum.test.js"),
			"const { sum } = require('./sum');\nif (sum(2, 3) !== 5) { console.error('FAIL: sum(2,3) should be 5'); process.exit(1); }\nconsole.log('ok');\n",
		);
		writeFileSync(
			join(repo, "package.json"),
			'{"name":"parser","version":"1.0.0","scripts":{"test":"node sum.test.js"}}\n',
		);
		g("add", ".");
		g("commit", "--quiet", "-m", "first");
	}
}

async function prepareProfile() {
	// Pair this computer, add a key, pick the project folder, accept the privacy
	// step, in a fresh profile; then freeze it as the base profile of every run.
	mkdirSync(home, { recursive: true });
	await setup().catch(() => undefined);
	const port = nextPort();
	execFileSync("rm", ["-rf", baseProfile]);
	const app = launch({
		profile: baseProfile,
		origin: stack.origin,
		port,
		home,
		modelUrl: stack.modelUrl,
	});
	const c = await attach(port);
	await c.send("Network.enable");
	await c.send("Network.setCookie", {
		name: "better-auth.session_token",
		value: stack.cookie,
		url: stack.origin,
		httpOnly: true,
		expires: Math.floor(Date.now() / 1000) + 86400,
	});
	await c.send("Page.navigate", { url: stack.origin });
	// The privacy card may not show (already accepted, or it waits for the setup card): the page itself is enough.
	await waitFor(
		c,
		`document.body.innerText.includes('Continue') || document.body.innerText.includes('Settings')`,
		60_000,
	);
	await dismissPrivacy(c);
	// The app pairs itself with the signed-in account (store auto-pair): wait for it.
	for (let i = 0; ; i++) {
		const st = await c
			.eval<{ paired: boolean }>(`window.ytimesyDesktop.local.status()`)
			.catch(() => ({ paired: false }));
		if (st.paired) break;
		if (i > 120) throw new Error("the app never paired itself");
		await delay(500);
	}
	await c.eval(
		`window.ytimesyDesktop.local.setModelKey('anthropic','sk-ant-ademark-bench-key')`,
	);
	await delay(1500);
	await quit(app, c);
	// The folder (the native picker cannot be driven): into the saved list, app closed.
	const file = join(baseProfile, "local-chats.json");
	const saved = JSON.parse(readFileSync(file, "utf8"));
	saved.folders = [repo];
	writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
	// Verify: relaunch, open a new chat on this computer.
	const verify = await open({ fresh: true });
	const v = await attach(verify.port);
	await waitFor(v, `${COMPOSER}`, 60_000);
	// The shortcut only works once the page has hydrated.
	await delay(5000);
	await newThreadKey(v);
	await waitFor(
		v,
		`document.querySelector('textarea[placeholder^="What would you like"]')`,
		30_000,
	);
	await chooseLocal(v);
	console.log(
		"setup ok: this computer, key and folder are chosen in a new chat",
	);
	await quit(verify.app, v);
}

// ---- speed tests ----------------------------------------------------------------
async function startToTyping(coldCaches: boolean) {
	const { app, port } = await open({ coldCaches });
	const t = await pageTarget(port, 90_000);
	const c = await Cdp.connect(t.webSocketDebuggerUrl);
	for (;;) {
		if (await composerAccepts(c)) break;
		if (now() - app.spawnedAt > 60_000)
			throw new Error("composer never accepted a key");
		await delay(10);
	}
	const ms = lastAccept - app.spawnedAt;
	return { ms, app, c };
}
async function cold() {
	const runs: number[] = [];
	for (let i = 0; i < RUNS; i++) {
		const r = await startToTyping(true);
		runs.push(r.ms / 1000);
		await quit(r.app, r.c);
	}
	save("cold_start_s", { runs, ...stats(runs) });
}
async function relaunch() {
	const runs: number[] = [];
	// One priming launch, a normal quit, then the timed relaunches on the same profile.
	copyProfile(baseProfile, runProfile);
	{
		const port = nextPort();
		const app = launch({
			profile: runProfile,
			origin: stack.origin,
			port,
			home,
			modelUrl: stack.modelUrl,
		});
		const c = await attach(port);
		await waitFor(c, COMPOSER, 60_000);
		await delay(3000);
		await quit(app, c);
	}
	for (let i = 0; i < RUNS; i++) {
		const port = nextPort();
		const app = launch({
			profile: runProfile,
			origin: stack.origin,
			port,
			home,
			modelUrl: stack.modelUrl,
		});
		const t = await pageTarget(port, 90_000);
		const c = await Cdp.connect(t.webSocketDebuggerUrl);
		for (;;) {
			if (await composerAccepts(c)) break;
			if (now() - app.spawnedAt > 60_000)
				throw new Error("composer never accepted a key");
			await delay(10);
		}
		runs.push((lastAccept - app.spawnedAt) / 1000);
		await quit(app, c);
	}
	save("relaunch_s", { runs, ...stats(runs) });
}
async function ready() {
	const r = await startToTyping(false);
	await dismissPrivacy(r.c);
	await delay(2500);
	return r;
}
async function newThread() {
	const { app, c } = await ready();
	const runs: number[] = [];
	// Start from an open thread, as in use.
	for (let i = 0; i < RUNS; i++) {
		await c.send("Page.navigate", {
			url: `${stack.origin}/thread/${stack.threads[i % stack.threads.length]}`,
		});
		await waitFor(
			c,
			`document.body.innerText.includes('Nothing else changes')`,
			30_000,
		);
		await delay(800);
		const t0 = now();
		await newThreadKey(c);
		for (;;) {
			if (await composerAccepts(c)) {
				const placeholder = await c.eval<string>(
					`${COMPOSER}?.placeholder ?? ''`,
					false,
				);
				if (placeholder.startsWith("What would you like")) break;
			}
			if (now() - t0 > 20_000) throw new Error("new thread never ready");
			await delay(5);
		}
		runs.push(lastAccept - t0);
		await clearComposer(c);
	}
	save("new_thread_ms", { runs, ...stats(runs) });
	await quit(app, c);
}
const FIRST_WORD_PROBE = `(() => {
	window.__fw = { t0: null, t1: null };
	addEventListener('keydown', e => { if (e.key === 'Enter' && window.__fw.t0 === null) window.__fw.t0 = performance.now(); }, true);
	const seen = () => document.body.innerText.includes('Hello there, friend.');
	const mo = new MutationObserver(() => { if (window.__fw.t0 !== null && window.__fw.t1 === null && seen()) { requestAnimationFrame(() => { window.__fw.t1 = performance.now(); }); mo.disconnect(); } });
	mo.observe(document.body, { childList: true, subtree: true, characterData: true });
})()`;
async function firstWord() {
	const { app, c } = await ready();
	const runs: number[] = [];
	const hops: unknown[] = [];
	// HOPS=1: the page's network events with wall clocks (adds a little overhead,
	// so the headline numbers are taken without it).
	const net: { at: number; what: string }[] = [];
	if (process.env.HOPS) {
		await c.send("Network.enable");
		const at = (what: string) => net.push({ at: Date.now(), what });
		c.on("Network.requestWillBeSent", (p) =>
			at(
				`req ${p.request.method} ${new URL(p.request.url).pathname.slice(0, 60)}`,
			),
		);
		c.on("Network.responseReceived", (p) =>
			at(
				`res ${p.response.status} ${new URL(p.response.url).pathname.slice(0, 60)}`,
			),
		);
		c.on("Network.webSocketCreated", (p) => at(`ws open ${p.url.slice(-40)}`));
		c.on("Network.webSocketFrameReceived", (p) =>
			at(`ws frame ${String(p.response.payloadData).length}b`),
		);
		c.on("Network.eventSourceMessageReceived", (p) =>
			at(`sse ${p.eventName} ${String(p.data).length}b`),
		);
	}
	// RTT_MS=80: a simulated round trip to the server on the page's requests
	// (Chromium's network emulation) and on the computer's edge requests (the
	// stack's edge-delay-ms file). Loopback otherwise.
	const rtt = Number(process.env.RTT_MS ?? 0);
	writeFileSync(join(out, "edge-delay-ms"), String(rtt));
	if (rtt) {
		await c.send("Network.enable");
		await c.send("Network.emulateNetworkConditions", {
			offline: false,
			latency: rtt,
			downloadThroughput: -1,
			uploadThroughput: -1,
		});
	}
	let failed = 0;
	for (let i = 0; i < RUNS; i++) {
		try {
			net.length = 0;
			await newThreadKey(c);
			await waitFor(
				c,
				`document.querySelector('textarea[placeholder^="What would you like"]')`,
				30_000,
			);
			await chooseLocal(c);
			await c.eval(`${COMPOSER}.focus()`, false);
			await typeText(c, "hi");
			await c.eval(FIRST_WORD_PROBE, false);
			await submit(c, () => c.eval(`window.__fw.t0 = null`, false));
			await waitFor(c, `window.__fw && window.__fw.t1 !== null`, 30_000, 50);
			const fw = await c.eval<{ t0: number; t1: number }>(`window.__fw`, false);
			runs.push(fw.t1 - fw.t0);
			if (process.env.HOPS) {
				const origin = await c.eval<number>(`performance.timeOrigin`, false);
				hops.push({
					t0: origin + fw.t0,
					t1: origin + fw.t1,
					net: net.filter((e) => e.at >= origin + fw.t0 - 50),
				});
			}
		} catch (error) {
			failed++;
			const why = await c
				.eval<string>(
					`'reply in page: ' + document.body.innerText.includes('Hello there') + ', probe: ' + JSON.stringify(window.__fw) + ', ' + location.pathname`,
					false,
				)
				.catch(() => "?");
			console.log(
				`first word run ${i} failed: ${String(error).split("\n")[0]} (${why})`,
			);
		}
		await delay(1500);
	}
	save(
		`first_word_ms${rtt ? `_rtt${rtt}` : ""}${process.env.LABEL ? `_${process.env.LABEL}` : ""}`,
		{
			runs,
			failedRuns: failed,
			...stats(runs),
			rtt_ms: rtt,
			note: "local route, anthropic key, replay server; send wakes the runner at once",
		},
	);
	writeFileSync(join(out, "edge-delay-ms"), "0");
	if (hops.length) save("first_word_hops", hops);
	await quit(app, c);
}
const TYPING_PROBE = `(() => {
	window.__ev = [];
	new PerformanceObserver(list => { for (const e of list.getEntries()) window.__ev.push([e.name, e.startTime, e.duration]); }).observe({ type: 'event', durationThreshold: 16, buffered: false });
	window.__keys = [];
	addEventListener('keydown', e => window.__keys.push(e.timeStamp), true);
})()`;
async function typeSixty(c: Cdp) {
	await c.eval(TYPING_PROBE, false);
	await c.eval(`${COMPOSER}.focus()`, false);
	for (let i = 0; i < 60; i++) {
		const ch = "abcdefghij"[i % 10] as string;
		await c.send("Input.dispatchKeyEvent", {
			type: "keyDown",
			key: ch,
			code: `Key${ch.toUpperCase()}`,
			text: ch,
			windowsVirtualKeyCode: ch.toUpperCase().charCodeAt(0),
		});
		await c.send("Input.dispatchKeyEvent", {
			type: "keyUp",
			key: ch,
			code: `Key${ch.toUpperCase()}`,
			windowsVirtualKeyCode: ch.toUpperCase().charCodeAt(0),
		});
		await delay(110);
	}
	await delay(500);
	const data = await c.eval<{
		ev: [string, number, number][];
		keys: number[];
		len: number;
	}>(
		`({ ev: window.__ev, keys: window.__keys, len: (${COMPOSER})?.value.length ?? 0 })`,
		false,
	);
	// Per key: the largest keydown/keypress/input event duration that started within 100 ms of it
	// (Event Timing reports start of event to the next paint, in 8 ms steps; under 16 ms is not
	// reported, so such keys count as 16 ms: an upper bound).
	const lag = data.keys.map((k) => {
		const mine = data.ev
			.filter(([, start]) => start >= k - 1 && start < k + 100)
			.map(([, , d]) => d);
		return mine.length ? Math.max(...mine) : 16;
	});
	const missed = 60 - data.len;
	return {
		lag,
		missed,
		reported: data.keys.filter((k) =>
			data.ev.some(([, s]) => s >= k - 1 && s < k + 100),
		).length,
	};
}
async function typing(c?: Cdp, label = "idle") {
	if (!c) {
		const { app, c: cc } = await ready();
		// With a long thread open.
		await cc.send("Page.navigate", {
			url: `${stack.origin}/thread/${stack.long}`,
		});
		await waitFor(cc, `${COMPOSER}`, 60_000);
		await delay(4000);
		const r = await typeSixty(cc);
		save("typing_lag_long_thread_ms", {
			p95: stats(r.lag).p95,
			median: stats(r.lag).median,
			max: stats(r.lag).max,
			missed: r.missed,
			keysWithReportedLatency: r.reported,
			n: 60,
			note: "Event Timing, real CDP keys; values are upper bounds below 16 ms",
		});
		await quit(app, cc);
	}
}
async function longThread() {
	const { app, c } = await ready();
	const runs: number[] = [];
	const gaps: number[] = [];
	for (let i = 0; i < RUNS; i++) {
		await c.send("Page.navigate", {
			url: `${stack.origin}/thread/${stack.threads[0]}`,
		});
		await waitFor(
			c,
			`document.body.innerText.includes('Nothing else changes')`,
			30_000,
		);
		await delay(1000);
		// In-app navigation to the long thread: its link in the list when there is one, else the
		// router (history API), which is what a click does.
		const t0 = now();
		await c.eval(
			`(() => { const a = document.querySelector('a[href*="${stack.long}"]'); if (a) a.click(); else { history.pushState({}, '', '/thread/${stack.long}'); dispatchEvent(new PopStateEvent('popstate')); } })()`,
			false,
		);
		for (;;) {
			const done = await c
				.eval<boolean>(
					`(() => { const t = ${COMPOSER}; return location.pathname.includes('${stack.long}') && document.body.innerText.includes('L ${Math.floor(Number(2000) / 2)}:') && !!t; })()`,
					false,
				)
				.catch(() => false);
			if (done && (await composerAccepts(c))) break;
			if (now() - t0 > 60_000) throw new Error("long thread never opened");
			await delay(10);
		}
		runs.push(lastAccept - t0);
		await clearComposer(c);
		if (i === 0) {
			// Scroll it: 60 wheel steps, count frames longer than 33 ms.
			await c.eval(
				`(() => { window.__gaps = []; let last = performance.now(); const f = (t) => { window.__gaps.push(t - last); last = t; if (!window.__stop) requestAnimationFrame(f); }; requestAnimationFrame(f); })()`,
				false,
			);
			for (let s = 0; s < 60; s++) {
				await c.send("Input.dispatchMouseEvent", {
					type: "mouseWheel",
					x: 700,
					y: 400,
					deltaX: 0,
					deltaY: -700,
				});
				await delay(30);
			}
			await delay(300);
			const g = await c.eval<number[]>(
				`(window.__stop = true, window.__gaps)`,
				false,
			);
			gaps.push(...g);
		}
	}
	const over33 = gaps.filter((g) => g > 33).length;
	save("long_thread_ms", {
		runs,
		...stats(runs),
		scroll: {
			frames: gaps.length,
			over33ms: over33,
			worstFrameMs: Math.max(0, ...gaps),
		},
		messages: 2000,
	});
	await quit(app, c);
}

// ---- memory, idle CPU, per thread -------------------------------------------------
async function visit(c: Cdp, id: string) {
	await c.send("Page.navigate", { url: `${stack.origin}/thread/${id}` });
	await waitFor(
		c,
		`document.body.innerText.includes('Nothing else changes')`,
		30_000,
	);
	await delay(1200);
}
async function memory() {
	const rest: number[] = [];
	const cpu: number[] = [];
	const perThread: number[] = [];
	let byKind: Record<string, number> = {};
	let procs: { kind: string; mb: number }[] = [];
	for (let r = 0; r < MEM_RUNS; r++) {
		const { app, c } = await ready();
		// 5 idle threads: opened one after another in the one window.
		for (const id of stack.threads.slice(0, 5)) await visit(c, id);
		await c.send("Page.navigate", {
			url: `${stack.origin}/thread/${stack.threads[0]}`,
		});
		await delay(30_000);
		const f5 = footprint(app.pid);
		rest.push(f5.total);
		byKind = f5.by;
		procs = f5.each;
		// Idle CPU: 60 s, window in front, nothing happening.
		const c0 = cpuSeconds(app.pid);
		const w0 = now();
		await delay(60_000);
		const c1 = cpuSeconds(app.pid);
		cpu.push(((c1 - c0) / ((now() - w0) / 1000)) * 100);
		// 5 -> 20 threads.
		for (const id of stack.threads.slice(5, 20)) await visit(c, id);
		await delay(15_000);
		const f20 = footprint(app.pid);
		perThread.push((f20.total - rest[rest.length - 1]!) / 15);
		await quit(app, c);
	}
	save("at_rest_mb", {
		runs: rest,
		...stats(rest),
		byProcessKind: byKind,
		processes: procs,
	});
	save("idle_cpu_pct", {
		runs: cpu,
		...stats(cpu),
		note: "ps cputime delta over 60 s of the live process tree, percent of one core",
	});
	save("per_thread_mb", {
		runs: perThread,
		...stats(perThread),
		note: "footprint(20 visited threads) - footprint(5), / 15",
	});
}

// ---- quick rest: the budget check's version of "at rest" and "idle CPU" -----------------
// Same steps as `memory` with a shorter settle (12 s) and CPU window (20 s).
// Saved under their own names: the numbers are not the 30 s / 60 s ones.
async function quickRest() {
	const rest: number[] = [];
	const cpu: number[] = [];
	let byKind: Record<string, number> = {};
	for (let r = 0; r < MEM_RUNS; r++) {
		const { app, c } = await ready();
		for (const id of stack.threads.slice(0, 5)) await visit(c, id);
		await c.send("Page.navigate", {
			url: `${stack.origin}/thread/${stack.threads[0]}`,
		});
		await delay(12_000);
		const f5 = footprint(app.pid);
		rest.push(f5.total);
		byKind = f5.by;
		const c0 = cpuSeconds(app.pid);
		const w0 = now();
		await delay(20_000);
		const c1 = cpuSeconds(app.pid);
		cpu.push(((c1 - c0) / ((now() - w0) / 1000)) * 100);
		await quit(app, c);
	}
	save("quick_at_rest_mb", {
		runs: rest,
		...stats(rest),
		byProcessKind: byKind,
	});
	save("quick_idle_cpu_pct", {
		runs: cpu,
		...stats(cpu),
		note: "ps cputime delta over 20 s of the live process tree, percent of one core",
	});
}

// ---- idle probe: where the idle CPU goes (diagnostic, not a budget) ---------------------
// After the memory test's steps: CPU of each process over 30 s, the renderer's
// task/script time over the same window, and a 15 s renderer CPU profile (top
// self-time functions).
async function idleProbe() {
	const { app, c } = await ready();
	for (const id of stack.threads.slice(0, 5)) await visit(c, id);
	await delay(12_000);
	const cpuOf = () => {
		const out: Record<number, { kind: string; s: number }> = {};
		for (const p of tree(app.pid)) {
			const text = execFileSync("ps", ["-o", "time=", "-p", String(p.pid)], {
				encoding: "utf8",
			}).trim();
			const m = text.match(/^(?:(\d+):)?(\d+):([\d.]+)$/);
			if (m)
				out[p.pid] = {
					kind: kindOf(p.command),
					s: Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]),
				};
		}
		return out;
	};
	await c.send("Performance.enable");
	const metric = async () =>
		Object.fromEntries(
			(
				(await c.send("Performance.getMetrics")) as {
					metrics: { name: string; value: number }[];
				}
			).metrics.map((m) => [m.name, m.value]),
		);
	const a = cpuOf();
	const m0 = await metric();
	await delay(30_000);
	const b = cpuOf();
	const m1 = await metric();
	const perProcess = Object.entries(b).map(([pid, v]) => ({
		pid,
		kind: v.kind,
		cpuPct: ((v.s - (a[Number(pid)]?.s ?? v.s)) / 30) * 100,
	}));
	await c.send("Profiler.enable");
	await c.send("Profiler.start");
	await delay(15_000);
	const { profile } = (await c.send("Profiler.stop")) as {
		profile: {
			nodes: {
				id: number;
				callFrame: { functionName: string; url: string; lineNumber: number };
			}[];
			samples: number[];
			timeDeltas: number[];
		};
	};
	const self = new Map<number, number>();
	for (const [i, id] of profile.samples.entries())
		self.set(id, (self.get(id) ?? 0) + (profile.timeDeltas[i] ?? 0));
	const top = profile.nodes
		.map((n) => ({
			fn: `${n.callFrame.functionName || "(anon)"} ${n.callFrame.url.split("/").slice(-1)[0]}:${n.callFrame.lineNumber}`,
			ms: (self.get(n.id) ?? 0) / 1000,
		}))
		.filter((n) => !/\(idle\)|\(program\)/.test(n.fn))
		.sort((x, y) => y.ms - x.ms)
		.slice(0, 12);
	save("idle_probe", {
		perProcess,
		rendererWindow30s: {
			taskMs: ((m1.TaskDuration ?? 0) - (m0.TaskDuration ?? 0)) * 1000,
			scriptMs: ((m1.ScriptDuration ?? 0) - (m0.ScriptDuration ?? 0)) * 1000,
			layoutMs: ((m1.LayoutDuration ?? 0) - (m0.LayoutDuration ?? 0)) * 1000,
		},
		profileTop15s: top,
	});
	await quit(app, c);
}

// ---- under load: 5 agents stream for 3 minutes ----------------------------------------
async function load() {
	const { app, c } = await ready();
	const f0 = footprint(app.pid);
	const chats: string[] = [];
	for (let i = 1; i <= 5; i++) {
		await startLocalChat(c, `STREAM ${i}`);
		await waitFor(c, `location.pathname.startsWith('/thread/')`, 60_000);
		chats.push(await c.eval<string>(`location.pathname`, false));
		await delay(3000);
	}
	// 6th view: the first streaming chat, visible.
	await c.send("Page.navigate", { url: `${stack.origin}${chats[0]}` });
	await delay(5000);
	const samples: { t: number; mb: number; cpu: number }[] = [];
	const t0 = now();
	let lastCpu = cpuSeconds(app.pid);
	let lastT = t0;
	let typed: Awaited<ReturnType<typeof typeSixty>> | undefined;
	let typedHidden: Awaited<ReturnType<typeof typeSixty>> | undefined;
	while (now() - t0 < 180_000) {
		await delay(15_000);
		const f = footprint(app.pid);
		const cp = cpuSeconds(app.pid);
		samples.push({
			t: (now() - t0) / 1000,
			mb: f.total,
			cpu: ((cp - lastCpu) / ((now() - lastT) / 1000)) * 100,
		});
		lastCpu = cp;
		lastT = now();
		if (!typed && now() - t0 > 30_000) {
			await waitFor(c, `${COMPOSER}`, 20_000);
			typed = await typeSixty(c);
			await clearComposer(c);
		}
		if (!typedHidden && now() - t0 > 90_000) {
			await newThreadKey(c);
			await waitFor(
				c,
				`document.querySelector('textarea[placeholder^="What would you like"]')`,
				20_000,
			);
			typedHidden = await typeSixty(c);
			await clearComposer(c);
			await c.send("Page.navigate", { url: `${stack.origin}${chats[0]}` });
		}
	}
	const fEnd = footprint(app.pid);
	save("under_load_mb", {
		startMb: f0.total,
		peakMb: Math.max(...samples.map((s) => s.mb)),
		endMb: fEnd.total,
		byProcessKind: fEnd.by,
		samples,
		note: "5 local chats streaming ~25 deltas/s each for 3 min; no tool processes (replay server)",
	});
	if (typed)
		save("typing_lag_5_streaming_visible_ms", {
			p95: stats(typed.lag).p95,
			median: stats(typed.lag).median,
			max: stats(typed.lag).max,
			missed: typed.missed,
			keysWithReportedLatency: typed.reported,
			n: 60,
		});
	if (typedHidden)
		save("typing_lag_5_streaming_newchat_ms", {
			p95: stats(typedHidden.lag).p95,
			median: stats(typedHidden.lag).median,
			max: stats(typedHidden.lag).max,
			missed: typedHidden.missed,
			keysWithReportedLatency: typedHidden.reported,
			n: 60,
		});
	await quit(app, c);
}

// ---- profile of startup (main process) --------------------------------------------------
async function profile() {
	const { app, c } = await ready();
	await c.send("Performance.enable");
	const m = await c.send<{ metrics: { name: string; value: number }[] }>(
		"Performance.getMetrics",
	);
	const nav = await c.eval<object>(
		`JSON.parse(JSON.stringify({ nav: performance.getEntriesByType('navigation')[0], paint: performance.getEntriesByType('paint'), resources: performance.getEntriesByType('resource').length, transferKB: Math.round(performance.getEntriesByType('resource').reduce((a,r)=>a+(r.transferSize||0),0)/1024), decodedKB: Math.round(performance.getEntriesByType('resource').reduce((a,r)=>a+(r.decodedBodySize||0),0)/1024), jsDecodedKB: Math.round(performance.getEntriesByType('resource').filter(r=>/\\.js(\\?|$)/.test(r.name)).reduce((a,r)=>a+(r.decodedBodySize||0),0)/1024) }))`,
		false,
	);
	const procs = tree(app.pid).map((p) => ({
		kind: kindOf(p.command),
		command: p.command
			.replace(/\/Users\/[^ ]*ytimesy\.app/g, "ytimesy.app")
			.slice(0, 160),
	}));
	save("profile_idle_app", {
		metrics: Object.fromEntries(m.metrics.map((x) => [x.name, x.value])),
		nav,
		processes: procs,
	});
	await quit(app, c);
}

// ---- where cold start goes: spawn -> page navigation start -> first paint -> typing ---------------
async function phases() {
	const rows: Record<string, number>[] = [];
	for (let i = 0; i < 5; i++) {
		copyProfile(baseProfile, runProfile);
		clearAppCaches(runProfile);
		const port = nextPort();
		const wallBefore = Date.now();
		const app = launch({
			profile: runProfile,
			origin: stack.origin,
			port,
			home,
			modelUrl: stack.modelUrl,
		});
		const t = await pageTarget(port, 90_000);
		const targetAt = now() - app.spawnedAt;
		const c = await Cdp.connect(t.webSocketDebuggerUrl);
		for (;;) {
			if (await composerAccepts(c)) break;
			await delay(10);
		}
		const typed = lastAccept - app.spawnedAt;
		const p = await c.eval<{
			origin: number;
			fcp: number;
			resp: number;
			dcl: number;
			load: number;
			url: string;
		}>(
			`(() => { const n = performance.getEntriesByType('navigation')[0]; const f = performance.getEntriesByName('first-contentful-paint')[0]; return { origin: performance.timeOrigin, fcp: f ? f.startTime : -1, resp: n.responseStart, dcl: n.domContentLoadedEventEnd, load: n.loadEventEnd, url: location.href }; })()`,
			false,
		);
		rows.push({
			spawnToDevtoolsTargetMs: targetAt,
			spawnToNavigationStartMs: p.origin - wallBefore,
			navStartToServerFirstByteMs: p.resp,
			navStartToFcpMs: p.fcp,
			navStartToDomContentLoadedMs: p.dcl,
			spawnToKeystrokeAcceptedMs: typed,
		});
		await quit(app, c);
	}
	save("cold_start_phases", {
		rows,
		note: "the page measured is the one loaded last (after any redirect); navStart values are of that navigation",
	});
}

// ---- what the local runner costs at rest: footprint with this computer turned off vs on ----
async function variants() {
	const rows: Record<string, unknown> = {};
	for (const variant of ["on", "off"]) {
		const reps: { total: number; by: Record<string, number> }[] = [];
		for (let i = 0; i < 2; i++) {
			copyProfile(baseProfile, runProfile);
			if (variant === "off") {
				const file = join(runProfile, "local-chats.json");
				const saved = JSON.parse(readFileSync(file, "utf8"));
				saved.turnedOff = true;
				writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
			}
			const port = nextPort();
			const app = launch({
				profile: runProfile,
				origin: stack.origin,
				port,
				home,
				modelUrl: stack.modelUrl,
			});
			const c = await attach(port);
			await waitFor(c, COMPOSER, 60_000);
			await dismissPrivacy(c);
			await delay(30_000);
			const f = footprint(app.pid);
			reps.push({ total: f.total, by: f.by });
			await quit(app, c);
		}
		rows[variant] = reps;
	}
	save("footprint_local_runner_on_vs_off", rows);
}

// ---- tokens through the replay server (free) ---------------------------------------------
async function tokensFake() {
	const { app, c } = await ready();
	const before = readFileSync(stack.requestLog, "utf8")
		.split("\n")
		.filter(Boolean).length;
	await startLocalChat(c, "hi");
	await waitFor(
		c,
		`document.body.innerText.includes('Hello there, friend.')`,
		60_000,
	);
	await delay(3000);
	const lines = readFileSync(stack.requestLog, "utf8")
		.split("\n")
		.filter(Boolean)
		.slice(before);
	const reqs = lines.map(
		(l) => JSON.parse(l) as { n: number; bytes: number; body: string },
	);
	const analysed = reqs.map((r) => {
		const b = JSON.parse(r.body) as {
			system?: unknown;
			tools?: { name: string }[];
			messages?: unknown[];
		};
		const len = (x: unknown) =>
			x === undefined ? 0 : JSON.stringify(x).length;
		return {
			bytes: r.bytes,
			systemChars: len(b.system),
			toolsChars: len(b.tools),
			toolCount: b.tools?.length ?? 0,
			toolNames: (b.tools ?? []).map((t) => t.name),
			messagesChars: len(b.messages),
			system:
				typeof b.system === "string" ? b.system : JSON.stringify(b.system),
		};
	});
	writeFileSync(
		join(out, "hello-request-bodies.json"),
		JSON.stringify(
			reqs.map((r) => JSON.parse(r.body)),
			null,
			1,
		),
	);
	save("tokens_hello_replay", {
		requests: analysed.map(({ system, ...rest }) => rest),
		note: "chars, not tokens: the replay server cannot count tokens",
	});
	await quit(app, c);
}

const run: Record<string, () => Promise<void>> = {
	setup: prepareProfile,
	cold,
	relaunch,
	newthread: newThread,
	firstword: firstWord,
	typing: () => typing(),
	longthread: longThread,
	memory,
	quickrest: quickRest,
	idleprobe: idleProbe,
	load,
	profile,
	variants,
	phases,
	"tokens-replay": tokensFake,
};
const wanted = String(values.tests).split(",").filter(Boolean);
for (const name of wanted) {
	if (
		(name === "tokens-claude" || name === "bare-cli") &&
		!values["allow-model"]
	) {
		console.error(
			`${name} spends real Claude plan usage: pass --allow-model to run it.`,
		);
		process.exit(2);
	}
	if (name === "tokens-claude" || name === "bare-cli") {
		const { runModelTest } = await import("./tokens");
		await runModelTest(name, {
			out,
			stack,
			save,
			open,
			attach,
			waitFor,
			quit,
			startLocalChat,
			ready,
			submit,
		});
		continue;
	}
	const fn = run[name];
	if (!fn) throw new Error(`unknown test ${name}`);
	console.log(`== ${name}`);
	await fn();
}
void appendFileSync;
void APP;
