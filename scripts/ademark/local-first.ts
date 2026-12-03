// Real-Electron proof of local-first phase 2 (docs/design/local-first-chats.md):
//   1. a chat that ran on this computer opens from the local store while the
//      the web Worker frozen (SIGSTOP) (and does NOT open that way with
//      YTIMESY_LOCAL_FIRST off: the control);
//   2. a follow-up send streams its first word, at loopback and with an
//      injected round trip.
//
//   node --import tsx scripts/ademark/local-first.ts --out <dir> --mode on|off [--rtt 0,80,150] [--runs 2]
//
// Needs the stack (stack.ts) and a prepared profile (measure.ts --tests setup)
// in the same --out, and ADEMARK_APP / ADEMARK_APP_DIR for the unpackaged app.
// Own ports only (--port, default 48500 and up); it kills only what it started.
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
	Cdp,
	copyProfile,
	type Launched,
	launch,
	pageTarget,
	tree,
} from "./lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		mode: { type: "string", default: "on" },
		rtt: { type: "string", default: "0" },
		runs: { type: "string", default: "2" },
		port: { type: "string", default: "48500" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	modelUrl: string;
	threads: string[];
	workerPid: number;
};
const on = values.mode !== "off";
const port = Number(values.port);
const home = join(out, "home");
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"]')`;
const ANSWER = "Hello there, friend.";

async function waitFor(c: Cdp, expression: string, timeoutMs = 30_000) {
	const end = Date.now() + timeoutMs;
	for (;;) {
		try {
			if (await c.eval<boolean>(`Boolean(${expression})`, false)) return true;
		} catch {
			// navigating
		}
		if (Date.now() > end) return false;
		await delay(25);
	}
}
const press = (
	c: Cdp,
	o: { key: string; code: string; vk: number; modifiers?: number },
) =>
	(async () => {
		for (const type of ["rawKeyDown", "keyUp"])
			await c.send("Input.dispatchKeyEvent", {
				type,
				key: o.key,
				code: o.code,
				windowsVirtualKeyCode: o.vk,
				modifiers: o.modifiers ?? 0,
			});
	})();
const text = (c: Cdp) =>
	c.eval<string>(`document.body.innerText`, false).catch(() => "");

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
}

async function enter(c: Cdp) {
	await c.eval(`${COMPOSER}?.focus()`, false);
	await press(c, { key: "Enter", code: "Enter", vk: 13 });
}

const results: Record<string, unknown> = { mode: on ? "on" : "off" };
copyProfile(join(out, "profile-base"), join(out, `profile-lf-${values.mode}`));
const app: Launched = launch({
	profile: join(out, `profile-lf-${values.mode}`),
	origin: stack.origin,
	port,
	home,
	modelUrl: stack.modelUrl,
	extraEnv: on
		? {
				YTIMESY_LOCAL_FIRST: "*",
				YTIMESY_DEV_AUTO_RECOVERY_FILE: join(out, "recovery.txt"),
				YTIMESY_DEV_AUTO_CONFIRM: "1",
				YTIMESY_DEV_HIDE_WINDOW: "1",
			}
		: { YTIMESY_LOCAL_FIRST: "", YTIMESY_DEV_HIDE_WINDOW: "1" },
});
try {
	const target = await pageTarget(port, 90_000);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Network.enable");
	await waitFor(c, COMPOSER, 60_000);
	await delay(2500);
	const bridge = await c.eval<{ chats: boolean }>(
		`({ chats: Boolean(window.ytimesyDesktop && window.ytimesyDesktop.chats) })`,
		false,
	);
	results.bridgeHasChats = bridge.chats;
	if (on) {
		const ready = await waitFor(
			c,
			`window.ytimesyDesktop.chats.list().then(r => r.available)`,
			1,
		);
		// the store opens once the runner restarts with its key: poll
		let open = false;
		for (let i = 0; i < 120 && !open; i++) {
			open = await c
				.eval<boolean>(
					`window.ytimesyDesktop.chats.list().then(r => r.available)`,
				)
				.catch(() => false);
			if (!open) await delay(500);
		}
		results.storeOpen = open;
		void ready;
	}

	// 1. Two chats on this computer (their first turns run here and are written to
	//    the store). The second is the newest, so the page reads that one ahead of a
	//    click and the first has to be opened by a real read.
	let chatUrl = "";
	for (const name of ["proof alpha", "proof gamma"]) {
		await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
		await waitFor(c, `document.querySelector('[data-kind=where-it-runs]')`);
		await chooseLocal(c);
		await c.eval(`${COMPOSER}.focus()`, false);
		await c.send("Input.insertText", { text: name });
		for (let i = 0; i < 3; i++) {
			await delay(400);
			await enter(c);
			if (
				await waitFor(
					c,
					`!document.querySelector('textarea[placeholder^="What would you like"]')`,
					6000,
				)
			)
				break;
		}
		results.firstTurnShown = await waitFor(
			c,
			`document.body.innerText.includes(${JSON.stringify(ANSWER)})`,
			60_000,
		);
		await delay(3000);
		if (name === "proof alpha")
			chatUrl = await c.eval<string>("location.href", false);
	}
	const chatId = chatUrl.split("/thread/")[1]?.split(/[?#]/)[0] ?? "";
	results.chatId = chatId;
	if (on) {
		let entry: unknown = null;
		for (let i = 0; i < 60; i++) {
			entry = await c.eval(
				`window.ytimesyDesktop.chats.list().then(r => (r.chats||[]).find(x => x.id === ${JSON.stringify(chatId)}) || null)`,
			);
			if ((entry as { complete?: boolean } | null)?.complete) break;
			await delay(500);
		}
		results.listEntry = entry;
		results.localTitleHeld = (entry as { title?: string } | null)?.title;
	}

	// 2. Open it from the sidebar with the server's session reads blocked. A
	//    different thread is loaded first so the chat is not held in memory.
	results.originBeforeNavigate = await c.eval<number>(
		"performance.timeOrigin",
		false,
	);
	await c.send("Page.navigate", {
		url: `${stack.origin}/thread/${stack.threads[0]}`,
	});
	await waitFor(
		c,
		`document.body.innerText.includes('Nothing else changes')`,
		30_000,
	);
	await delay(1500);
	// The page also keeps each opened chat in the browser (IndexedDB, chat-cache.ts).
	// Cleared now that the old page is gone (it wrote the chat on its way out), so
	// what shows next can only come from a read.
	await c.send("Storage.clearDataForOrigin", {
		origin: stack.origin,
		storageTypes: "indexeddb,cache_storage",
	});
	// GET server functions can be answered from Chromium's HTTP cache: cleared and
	// off, so a read that reaches the server really has to reach it.
	await c.send("Network.clearBrowserCache");
	await c.send("Network.setCacheDisabled", { cacheDisabled: true });
	results.chatCacheRows = await c.eval(
		`new Promise(res => { const r = indexedDB.open('ytimesy-chat-cache'); r.onsuccess = () => { const db = r.result; if (!db.objectStoreNames.contains('chatViews')) { res(-1); return; } const q = db.transaction('chatViews').objectStore('chatViews').count(); q.onsuccess = () => res(q.result); q.onerror = () => res(-2); }; r.onerror = () => res(-3); })`,
	);
	results.beforeClick = await c.eval(
		`JSON.stringify({ href: location.href, origin: performance.timeOrigin, openChat: [...document.querySelectorAll('li[data-kind=agentMessage]')].length })`,
		false,
	);
	results.chatInMemoryOrCache = await c.eval(
		`document.body.innerText.includes(${JSON.stringify(ANSWER)})`,
		false,
	);
	// The web Worker (and its workerd children, started by the stack) is stopped
	// with SIGSTOP: every request the page makes to the server, the live socket
	// included, hangs. Nothing is "blocked by pattern": a read that reaches the
	// server cannot answer.
	const frozen = tree(stack.workerPid).map((p) => p.pid);
	const thaw = () => {
		for (const pid of frozen)
			try {
				process.kill(pid, "SIGCONT");
			} catch {
				// gone
			}
	};
	process.on("exit", thaw);
	for (const pid of frozen) process.kill(pid, "SIGSTOP");
	results.frozenProcesses = frozen.length;
	results.serverAnswersWhileFrozen = await c.eval<string>(
		`new Promise(res => { const a = new AbortController(); const t = setTimeout(() => { a.abort(); res('hung'); }, 3000); fetch('/privacy?nocache=' + Math.random(), { signal: a.signal, cache: 'no-store' }).then(r => { clearTimeout(t); res('status ' + r.status); }).catch(e => { clearTimeout(t); res('error ' + e.name); }); })`,
	);
	const asked: string[] = [];
	c.on("Network.requestWillBeSent", (p) =>
		asked.push(
			`${p.request.method} ${new URL(p.request.url).pathname.slice(0, 32)}`,
		),
	);
	const consoleLines: string[] = [];
	await c.send("Runtime.enable");
	c.on("Runtime.exceptionThrown", (p) =>
		consoleLines.push(
			`EXC ${String(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text).slice(0, 200)}`,
		),
	);
	c.on("Runtime.consoleAPICalled", (p) => {
		if (p.type === "error" || p.type === "warning")
			consoleLines.push(
				`${p.type} ${(p.args ?? [])
					.map((a: { value?: unknown; description?: string }) =>
						String(a.value ?? a.description),
					)
					.join(" ")
					.slice(0, 200)}`,
			);
	});
	const answered: string[] = [];
	c.on("Network.responseReceived", (p) =>
		answered.push(
			`${p.response.status} ${new URL(p.response.url).pathname.slice(0, 30)} disk=${p.response.fromDiskCache} sw=${p.response.fromServiceWorker} type=${p.type}`,
		),
	);
	c.on("Network.requestServedFromCache", (p) =>
		answered.push(`cache ${p.requestId}`),
	);
	try {
		const clicked = await clickText(c, "a, button, [role=link]", "proof alpha");
		results.clickedSidebarChat = clicked;
		const shown = `[...document.querySelectorAll('li[data-kind=agentMessage]')].some(e => e.textContent.includes(${JSON.stringify(ANSWER)}))`;
		results.shownWhileFrozen = await waitFor(c, shown, 12_000);
		// Held, not a flash: still there while the server stays frozen.
		await delay(5000);
		results.stillShownAfter5s = await c.eval<boolean>(shown, false);
		results.userMessageShown = await c.eval<boolean>(
			`[...document.querySelectorAll('li[data-kind=userMessage]')].some(e => e.textContent.includes('proof alpha'))`,
			false,
		);
		if (on)
			results.manualPage = await c.eval(
				`window.ytimesyDesktop.chats.page({ chatId: ${JSON.stringify(chatId)} }).then(r => JSON.stringify({ local: r.local, reason: r.reason, items: r.items && r.items.length, fields: r.fields && Object.keys(r.fields), token: r.token, turnStatus: r.turnStatus }))`,
			);
		results.domAfter = await c.eval(
			`JSON.stringify({ href: location.href, lis: [...document.querySelectorAll('li[data-kind]')].map(e => e.getAttribute('data-kind')), mainText: (document.querySelector('main')?.innerText ?? '').slice(0, 400), skeleton: document.querySelectorAll('[class*=skeleton],[aria-busy=true]').length })`,
			false,
		);
		results.answeredWhileFrozen = answered.slice(0, 12);
		results.consoleWhileFrozen = consoleLines.slice(-8);
		results.requestsWhileFrozen = [...new Set(asked)].slice(0, 12);
		results.answerElement = await c.eval(
			`(() => { const all=[...document.querySelectorAll('*')].filter(e => e.children.length===0 && (e.textContent||'').includes(${JSON.stringify(ANSWER)})); return all.map(e => { const chain=[]; for (let n=e; n && chain.length<6; n=n.parentElement) chain.push(n.tagName.toLowerCase()+(n.dataset&&n.dataset.kind?'[kind='+n.dataset.kind+']':'')+(n.getAttribute('role')?'[role='+n.getAttribute('role')+']':'')+(n.getAttribute('data-testid')?'[t='+n.getAttribute('data-testid')+']':'')); return chain.join(' < '); }); })()`,
			false,
		);
		results.bodyHead = (await text(c)).slice(0, 160);
		results.afterClick = await c.eval(
			`JSON.stringify({ href: location.href, origin: performance.timeOrigin, agentMessages: [...document.querySelectorAll('li[data-kind=agentMessage]')].length, entries: performance.getEntriesByType('resource').slice(-6).map(e => e.name.slice(-50) + ' ' + Math.round(e.duration)) })`,
			false,
		);
	} finally {
		thaw();
	}
	await delay(1500);

	// 3. First word of a follow-up, at loopback and with an injected round trip.
	const rtts = String(values.rtt)
		.split(",")
		.map((x) => Number(x));
	const firstWords: Record<string, number[]> = {};
	for (const rtt of rtts) {
		writeFileSync(join(out, "edge-delay-ms"), String(rtt));
		await c.send("Network.emulateNetworkConditions", {
			offline: false,
			latency: rtt,
			downloadThroughput: -1,
			uploadThroughput: -1,
		});
		const list: number[] = [];
		for (let run = 0; run < Number(values.runs); run++) {
			await waitFor(c, COMPOSER, 30_000);
			await c.eval(`${COMPOSER}.focus()`, false);
			const before = await c.eval<number>(
				`document.body.innerText.split(${JSON.stringify(ANSWER)}).length - 1`,
				false,
			);
			await c.send("Input.insertText", { text: `proof beta ${rtt} ${run}` });
			await c.eval(
				`(() => { window.__fw = { t0: null, t1: null }; addEventListener('keydown', e => { if (e.key === 'Enter' && window.__fw.t0 === null) window.__fw.t0 = performance.now(); }, true);
				 const count = () => document.body.innerText.split(${JSON.stringify(ANSWER)}).length - 1;
				 const mo = new MutationObserver(() => { if (window.__fw.t0 !== null && window.__fw.t1 === null && count() > ${before}) { requestAnimationFrame(() => { window.__fw.t1 = performance.now(); }); mo.disconnect(); } });
				 mo.observe(document.body, { childList: true, subtree: true, characterData: true }); })()`,
				false,
			);
			await delay(300);
			await enter(c);
			const got = await waitFor(
				c,
				`window.__fw && window.__fw.t1 !== null`,
				30_000,
			);
			if (got) {
				const fw = await c.eval<{ t0: number; t1: number }>(
					`window.__fw`,
					false,
				);
				list.push(Math.round(fw.t1 - fw.t0));
			}
			await delay(1500);
		}
		firstWords[String(rtt)] = list;
	}
	results.firstWordMs = firstWords;
	await c.send("Network.emulateNetworkConditions", {
		offline: false,
		latency: 0,
		downloadThroughput: -1,
		uploadThroughput: -1,
	});
	writeFileSync(join(out, "edge-delay-ms"), "0");
	c.close();
} finally {
	await app.quit();
}
console.log(`LOCALFIRST ${JSON.stringify(results)}`);
writeFileSync(
	join(out, `local-first-${values.mode}.json`),
	JSON.stringify(results, null, 2),
);
process.exit(0);
