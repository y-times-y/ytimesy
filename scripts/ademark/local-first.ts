// Real-Electron proof of local-first phase 2 (docs/design/local-first-chats.md):
//   1. a chat that ran on this computer opens from the local store while every
//      request the page makes to the server is failed in Chromium (CDP
//      Fetch.failRequest plus offline), and a follow-up sent then streams its
//      answer (and does NOT, with YTIMESY_LOCAL_FIRST off: the control);
//   2. a follow-up send streams its first word, at loopback and with an
//      injected round trip.
//
//   node --import tsx scripts/ademark/local-first.ts --out <dir> --mode on|off [--rtt 0,80,150] [--runs 2]
//
// Needs the stack (stack.ts) and a prepared profile (measure.ts --tests setup)
// in the same --out, and ADEMARK_APP / ADEMARK_APP_DIR for the unpackaged app.
// Own ports only (--port, default 48500 and up); it kills only what it started.
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { Cdp, copyProfile, type Launched, launch, pageTarget } from "./lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		mode: { type: "string", default: "on" },
		rtt: { type: "string", default: "0" },
		runs: { type: "string", default: "2" },
		port: { type: "string", default: "48500" },
		offline: { type: "boolean", default: false },
		// The sends the computer keeps for itself: a message behind a running turn,
		// a message with a file, and a send while the server is out of reach.
		extras: { type: "boolean", default: false },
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
/**
 * A person sends the next message after the last turn has finished: wait until
 * the store says the chat is idle (a message sent while a turn runs is queued
 * behind it by design, and is the server's). Records how long that took.
 */
async function waitIdle(c: Cdp, chatId: string, label: string) {
	const t0 = Date.now();
	if (!on) {
		await delay(4000);
		return;
	}
	for (;;) {
		const state = await c
			.eval<string>(
				`window.ytimesyDesktop.chats.list().then(r => (r.chats || []).find(x => x.id === ${JSON.stringify(chatId)})?.state ?? 'none')`,
			)
			.catch(() => "error");
		if (state === "idle" || Date.now() - t0 > 60_000) {
			(results.idleWaitMs as Record<string, unknown>)[label] =
				`${Date.now() - t0} (${state})`;
			return;
		}
		await delay(50);
	}
}
results.idleWaitMs = {};

/** What the scripted model was asked: each request's last user message, in order. */
function modelAsked(): string[] {
	return readFileSync(join(out, "model-requests.jsonl"), "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => {
			const { body } = JSON.parse(line) as { body: string };
			try {
				const messages = (
					JSON.parse(body) as {
						messages: { role: string; content: string | { text?: string }[] }[];
					}
				).messages;
				const last = [...messages].reverse().find((m) => m.role === "user");
				const content = last?.content;
				return typeof content === "string"
					? content
					: (content ?? []).map((b) => b.text ?? "").join("");
			} catch {
				return "";
			}
		});
}
const answersOnPage = (c: Cdp) =>
	c.eval<number>(
		`document.body.innerText.split(${JSON.stringify(ANSWER)}).length - 1`,
		false,
	);
/** Types a message and sends it; checks the text really landed and that the composer emptied (a swallowed key is retried). */
async function sendText(c: Cdp, message: string) {
	const shown = `document.body.innerText.includes(${JSON.stringify(message)})`;
	for (let attempt = 0; attempt < 6; attempt++) {
		await waitFor(c, COMPOSER, 15_000);
		await c.eval(`${COMPOSER}.focus()`, false);
		const held = await c.eval<string>(`${COMPOSER}.value`, false);
		if (held !== message) {
			await c.eval(`${COMPOSER}.select()`, false);
			await c.send("Input.insertText", { text: message });
			await delay(300);
			// The text did not land (the composer was not ready): again, not a send of nothing.
			if ((await c.eval<string>(`${COMPOSER}.value`, false)) !== message)
				continue;
		}
		await enter(c);
		if (await waitFor(c, shown, 3000)) return;
	}
}
const edgeStarts = () =>
	readFileSync(join(out, "edge-log.jsonl"), "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as { at: number; status: number });

/**
 * The sends the computer keeps for itself, with the page cut off from the server:
 * (a) a message sent behind a running turn waits on the computer and starts in
 * order, (b) a message with a file gives the model the file's place on this
 * computer, and (c) a send while the computer cannot reach the server runs on
 * and is registered when the server comes back (past the old 30 s bound).
 */
async function extras(c: Cdp, chatId: string) {
	const e: Record<string, unknown> = {};
	results.extras = e;
	// (a) queue behind a running turn.
	await waitIdle(c, chatId, "extras-queue");
	writeFileSync(join(out, "model-delay-ms"), "4000");
	const askedBefore = modelAsked().length;
	const answersA = await answersOnPage(c);
	await sendText(c, "proof queue one");
	await delay(1200);
	await sendText(c, "proof queue two");
	await delay(1000);
	e.queueTwoShownWhileOneRuns = await c.eval<boolean>(
		`document.body.innerText.includes('proof queue two')`,
		false,
	);
	e.queueHeldByComputer = await c.eval<number>(
		`window.ytimesyDesktop.chats.queued({ chatId: ${JSON.stringify(chatId)} }).then(r => r.length)`,
	);
	e.modelRequestsWhileOneRuns = modelAsked().length - askedBefore;
	e.queueBothAnswered = await waitFor(
		c,
		`document.body.innerText.split(${JSON.stringify(ANSWER)}).length - 1 >= ${answersA + 2}`,
		40_000,
	);
	const queueAsked = modelAsked().slice(askedBefore);
	e.queueOrderAsAsked = queueAsked.map((t) => t.slice(0, 40));
	e.queueInOrder =
		queueAsked.findIndex((t) => t.includes("proof queue one")) !== -1 &&
		queueAsked.findIndex((t) => t.includes("proof queue one")) <
			queueAsked.findIndex((t) => t.includes("proof queue two"));
	writeFileSync(join(out, "model-delay-ms"), "0");
	await waitIdle(c, chatId, "extras-after-queue");
	e.queueLeftAfter = await c.eval<number>(
		`window.ytimesyDesktop.chats.queued({ chatId: ${JSON.stringify(chatId)} }).then(r => r.length)`,
	);

	// (b) a message with a file.
	const file = join(out, "proof-note.txt");
	writeFileSync(file, "PROOF-ATTACHMENT-CONTENT\n");
	const { root } = await c.send<{ root: { nodeId: number } }>(
		"DOM.getDocument",
		{},
	);
	const input = await c.send<{ nodeId: number }>("DOM.querySelector", {
		nodeId: root.nodeId,
		selector: "input[type=file]",
	});
	e.fileInputFound = input.nodeId > 0;
	const startsBefore = edgeStarts().filter((s) => s.status === 200).length;
	const answersB = await answersOnPage(c);
	const askedB = modelAsked().length;
	await c.send("DOM.setFileInputFiles", {
		nodeId: input.nodeId,
		files: [file],
	});
	await delay(500);
	await sendText(c, "proof with a file");
	e.fileSendAnswered = await waitFor(
		c,
		`document.body.innerText.split(${JSON.stringify(ANSWER)}).length - 1 > ${answersB}`,
		20_000,
	);
	const fileAsked = modelAsked().slice(askedB).join("\n");
	e.modelToldTheFile =
		fileAsked.includes("proof-note.txt") &&
		fileAsked.includes("The user attached");
	e.fileTileShown = await c.eval<boolean>(
		`document.body.innerText.includes('proof-note')`,
		false,
	);
	await delay(1500);
	e.fileSendRegisteredWithServer =
		edgeStarts().filter((s) => s.status === 200).length - startsBefore;
	await waitIdle(c, chatId, "extras-after-file");

	// (c) the server out of reach for this computer: the turn runs on, the send is kept.
	writeFileSync(join(out, "edge-down"), "1");
	const answersC = await answersOnPage(c);
	const downAt = Date.now();
	const starts200 = edgeStarts().filter((s) => s.status === 200).length;
	await sendText(c, "proof while the server is out of reach");
	e.offlineSendAnswered = await waitFor(
		c,
		`document.body.innerText.split(${JSON.stringify(ANSWER)}).length - 1 > ${answersC}`,
		20_000,
	);
	// Past the old 30 s bound, with the registration still failing.
	await delay(Math.max(0, 38_000 - (Date.now() - downAt)));
	e.offlineAnswerStillShownAfter38s = await c.eval<boolean>(
		`document.body.innerText.split(${JSON.stringify(ANSWER)}).length - 1 > ${answersC}`,
		false,
	);
	e.offlineMessageStillShownAfter38s = await c.eval<boolean>(
		`document.body.innerText.includes('proof while the server is out of reach')`,
		false,
	);
	e.offlineRefusedShown = await c.eval<string>(
		`(document.body.innerText.match(/(could not be reached|was not sent)[^\\n]{0,60}/) || [''])[0]`,
		false,
	);
	e.registrationsFailedWhileDown = edgeStarts().filter(
		(s) => s.status === 503 && s.at >= downAt,
	).length;
	e.registeredWhileDown =
		edgeStarts().filter((s) => s.status === 200).length - starts200;
	rmSync(join(out, "edge-down"), { force: true });
	const upAt = Date.now();
	for (let i = 0; i < 120; i++) {
		if (edgeStarts().filter((s) => s.status === 200).length > starts200) break;
		await delay(500);
	}
	e.registeredAfterServerReturnedMs =
		edgeStarts().filter((s) => s.status === 200 && s.at >= upAt).length > 0
			? Date.now() - upAt
			: null;
	await waitIdle(c, chatId, "extras-after-offline");
	e.answerStillShownAfterRegistration = await c.eval<boolean>(
		`document.body.innerText.split(${JSON.stringify(ANSWER)}).length - 1 > ${answersC}`,
		false,
	);
}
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
	let gammaUrl = "";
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
		else gammaUrl = await c.eval<string>("location.href", false);
	}
	const gammaId = gammaUrl.split("/thread/")[1]?.split(/[?#]/)[0] ?? "";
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
	// The page cannot reach the server at all: every request to the stack's
	// origin is failed in Chromium itself (CDP Fetch.failRequest, the page's own
	// network stack: fetches, server functions, images), and the page is put
	// offline (which also refuses WebSockets). The Worker itself keeps running,
	// so the app's main process (the runner) can still register a send with it:
	// this proves what the PAGE reads, and nothing else. Every failed request is
	// counted, so "the page never needed the server" is a number, not a guess.
	const blockedRequests: string[] = [];
	let blocking = false;
	const onPaused = (p: {
		requestId: string;
		request: { url: string; method: string };
	}) => {
		blockedRequests.push(
			`${p.request.method} ${new URL(p.request.url).pathname.slice(0, 32)}`,
		);
		void c
			.send("Fetch.failRequest", {
				requestId: p.requestId,
				errorReason: "BlockedByClient",
			})
			.catch(() => undefined);
	};
	const block = async () => {
		blocking = true;
		c.on("Fetch.requestPaused", (p) => {
			if (blocking) onPaused(p);
		});
		await c.send("Fetch.enable", {
			// Server functions: every chat read and send of the page is one (GET and POST).
			// The sign-in check, static files and the live socket stay up, so the
			// page loads and stays signed in; only its data is cut.
			patterns: [{ urlPattern: `${stack.origin}/_serverFn/*` }],
		});
		// Offline emulation is optional: it makes the page show its own "offline"
		// banner and stop asking, which would hide a read that depends on the server.
		if (values.offline)
			await c.send("Network.emulateNetworkConditions", {
				offline: true,
				latency: 0,
				downloadThroughput: -1,
				uploadThroughput: -1,
			});
	};
	const thaw = async () => {
		blocking = false;
		await c.send("Fetch.disable").catch(() => undefined);
		await c
			.send("Network.emulateNetworkConditions", {
				offline: false,
				latency: 0,
				downloadThroughput: -1,
				uploadThroughput: -1,
			})
			.catch(() => undefined);
	};
	// The sidebar's list is the server's too: the page tells the store which project
	// lists each chat (once it has read the list), so the store's own list can fill
	// the sidebar when the server's list is out of reach. Wait for that before the cut.
	if (on) {
		let noted: unknown = null;
		for (let i = 0; i < 80; i++) {
			noted = await c
				.eval(
					`window.ytimesyDesktop.chats.list().then(r => (r.chats||[]).filter(x => x.projectId).map(x => x.id))`,
				)
				.catch(() => null);
			if (Array.isArray(noted) && noted.includes(chatId)) break;
			await delay(500);
		}
		results.projectsNotedForChats = Array.isArray(noted) ? noted.length : -1;
	}
	// Gamma is archived on the server (the rehearsal database only): the server's
	// list no longer has it, this computer's store still does.
	execFileSync("docker", [
		"exec",
		"ytimesy-rehearsal-db",
		"psql",
		"-U",
		"rehearsal",
		"-d",
		`ademark_${new URL(stack.origin).port}`,
		"-c",
		`update agent_session set archived_at=now() where id='${gammaId}'`,
	]);
	await block();
	results.blockedBy = values.offline
		? "cdp Fetch.failRequest + offline"
		: "cdp Fetch.failRequest";
	results.serverAnswersWhileBlocked = await c.eval<string>(
		`new Promise(res => { const a = new AbortController(); const t = setTimeout(() => { a.abort(); res('hung'); }, 3000); fetch('/_serverFn/probe?nocache=' + Math.random(), { signal: a.signal, cache: 'no-store' }).then(r => { clearTimeout(t); res('status ' + r.status); }).catch(e => { clearTimeout(t); res('error ' + e.name); }); })`,
	);
	// The page's own memory also holds chats it read ahead (up to 12 views), which
	// no storage clearing reaches: reload it now, with the data blocked, so it
	// starts empty and cannot have read anything it could still show.
	await c.send("Page.reload");
	await delay(1500);
	await waitFor(c, COMPOSER, 30_000);
	await delay(2500);
	results.afterReloadHoldsChat = await c.eval<boolean>(
		`document.body.innerText.includes(${JSON.stringify(ANSWER)})`,
		false,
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
		// The sidebar with the server's list cut. The server-rendered list of the
		// reloaded page holds the chats the server lists (alpha); gamma was archived
		// on the server before the reload, so the server's list lacks it. When the
		// page's own refetch of the list fails, this computer's list fills the
		// sidebar with it (title from its first message); without local-first
		// nothing does. Waited for in both modes: the list refetches every 60 s.
		const rowOf = (id: string) =>
			`document.querySelector('[data-chat-id="${id}"]')`;
		results.sidebarAlphaRowFromServerRender = await c.eval<boolean>(
			`Boolean(${rowOf(chatId)})`,
			false,
		);
		results.sidebarGammaRowRightAfterReload = await c.eval<boolean>(
			`Boolean(${rowOf(gammaId)})`,
			false,
		);
		const blockedBefore = blockedRequests.length;
		results.sidebarGammaRowShownWhileBlocked = await waitFor(
			c,
			rowOf(gammaId),
			75_000,
		);
		results.sidebarRefetchesBlockedWhileWaiting =
			blockedRequests.length - blockedBefore;
		results.sidebarDebug = await c.eval(
			`(async () => ({ gamma: ${JSON.stringify(gammaId.slice(0, 8))}, rows: [...document.querySelectorAll('[data-chat-id]')].map(e => e.dataset.chatId.slice(0, 8)), entry: ${on} ? ((await window.ytimesyDesktop.chats.list()).chats || []).filter(x => x.id === ${JSON.stringify(gammaId)}).map(x => ({ projectId: x.projectId && x.projectId.slice(0, 8), complete: x.complete, state: x.state })) : null }))()`,
		);
		results.sidebarGammaRowText = await c.eval<string>(
			`(${rowOf(gammaId)}?.textContent || '').trim().slice(0, 60)`,
			false,
		);
		results.sidebarRowsWhileBlocked = await c.eval<number>(
			`document.querySelectorAll('[data-chat-id]').length`,
			false,
		);
		// The sidebar's list comes from the server (blocked), so the chat is opened
		// by the router itself, the way a sidebar click does: history + popstate.
		results.clickedSidebarChat = await c.eval<boolean>(
			`(() => { history.pushState({}, '', '/thread/${chatId}'); dispatchEvent(new PopStateEvent('popstate', { state: {} })); return true; })()`,
			false,
		);
		const shown = `[...document.querySelectorAll('li[data-kind=agentMessage]')].some(e => e.textContent.includes(${JSON.stringify(ANSWER)}))`;
		results.shownWhileBlocked = await waitFor(c, shown, 12_000);
		// Held, not a flash: still there while the server stays frozen.
		await delay(5000);
		results.stillShownAfter5sBlocked = await c.eval<boolean>(shown, false);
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
		results.answeredWhileBlocked = answered.slice(0, 12);
		results.consoleWhileBlocked = consoleLines.slice(-8);
		results.requestsWhileBlocked = [...new Set(asked)].slice(0, 12);
		results.failedRequestsWhileBlocked = blockedRequests.length;
		results.failedRequestNames = [...new Set(blockedRequests)].slice(0, 12);
		results.answerElement = await c.eval(
			`(() => { const all=[...document.querySelectorAll('*')].filter(e => e.children.length===0 && (e.textContent||'').includes(${JSON.stringify(ANSWER)})); return all.map(e => { const chain=[]; for (let n=e; n && chain.length<6; n=n.parentElement) chain.push(n.tagName.toLowerCase()+(n.dataset&&n.dataset.kind?'[kind='+n.dataset.kind+']':'')+(n.getAttribute('role')?'[role='+n.getAttribute('role')+']':'')+(n.getAttribute('data-testid')?'[t='+n.getAttribute('data-testid')+']':'')); return chain.join(' < '); }); })()`,
			false,
		);
		results.bodyHead = (await text(c)).slice(0, 160);
		results.afterClick = await c.eval(
			`JSON.stringify({ href: location.href, origin: performance.timeOrigin, agentMessages: [...document.querySelectorAll('li[data-kind=agentMessage]')].length, entries: performance.getEntriesByType('resource').slice(-6).map(e => e.name.slice(-50) + ' ' + Math.round(e.duration)) })`,
			false,
		);
		// 2b. A follow-up sent from the page while it still cannot reach the server.
		//     With local-first on, the send starts on this computer (the app's own
		//     process registers it) and the answer streams to the page over the
		//     bridge; with it off, the page's send is a server call and fails.
		await waitIdle(c, chatId, "before-blocked-send");
		const answersBefore = await c.eval<number>(
			`document.body.innerText.split(${JSON.stringify(ANSWER)}).length - 1`,
			false,
		);
		const failedBefore = blockedRequests.length;
		await waitFor(c, COMPOSER, 15_000);
		await c.eval(`${COMPOSER}.focus()`, false);
		await c.send("Input.insertText", { text: "proof blocked follow-up" });
		await delay(300);
		await enter(c);
		results.blockedSendAnswered = await waitFor(
			c,
			`document.body.innerText.split(${JSON.stringify(ANSWER)}).length - 1 > ${answersBefore}`,
			20_000,
		);
		results.blockedSendUserMessageShown = await c.eval<boolean>(
			`document.body.innerText.includes('proof blocked follow-up')`,
			false,
		);
		results.blockedSendFailedRequests = blockedRequests.length - failedBefore;
		results.blockedSendErrorText = await c.eval<string>(
			`(document.body.innerText.match(/(could not|failed|Failed|Retry|offline)[^\\n]{0,80}/) || [''])[0]`,
			false,
		);
		if (on && values.extras) await extras(c, chatId);
	} catch (error) {
		// Keep what was seen: a page that cannot load without the server is a result.
		results.blockedStepError = String(error).slice(0, 300);
		results.failedRequestNames = [...new Set(blockedRequests)].slice(0, 20);
		results.failedRequestsWhileBlocked = blockedRequests.length;
		results.pageLocation = await c
			.eval<string>("location.href", false)
			.catch(() => "?");
	} finally {
		await thaw();
	}
	if (results.blockedStepError) {
		await c.send("Page.navigate", { url: `${stack.origin}/thread/${chatId}` });
		await waitFor(c, COMPOSER, 60_000);
		await delay(3000);
	}
	await delay(1500);

	// The decline log (content-free lines the page and the app write).
	const sendLog: string[] = [];
	c.on("Runtime.consoleAPICalled", (p) => {
		const line = (p.args ?? [])
			.map((a: { value?: unknown; description?: string }) =>
				String(a.value ?? a.description),
			)
			.join(" ");
		if (line.includes("[local-send]")) sendLog.push(line.slice(0, 200));
	});
	results.sendLog = sendLog;
	const trace: { at: number; what: string }[] = [];
	c.on("Network.requestWillBeSent", (p) =>
		trace.push({
			at: Date.now(),
			what: `${p.request.method} ${new URL(p.request.url).pathname.slice(0, 40)}`,
		}),
	);
	const traces: Record<string, string[]> = {};
	results.runLog = [];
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
			await waitIdle(c, chatId, `${rtt}/${run}`);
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
			const enterAt = Date.now();
			await enter(c);
			const got = await waitFor(
				c,
				`window.__fw && window.__fw.t1 !== null`,
				30_000,
			);
			traces[`${rtt}/${run}`] = trace
				.filter((t) => t.at >= enterAt)
				.map((t) => `+${t.at - enterAt} ${t.what}`);
			if (got) {
				const fw = await c.eval<{ t0: number; t1: number }>(
					`window.__fw`,
					false,
				);
				list.push(Math.round(fw.t1 - fw.t0));
				// Wall-clock Enter time, to line a slow run up with the stack's
				// edge-requests.jsonl and model-requests.jsonl.
				(results.runLog as unknown[]).push({
					rtt,
					run,
					enterAt,
					firstWordMs: Math.round(fw.t1 - fw.t0),
				});
			}
			await delay(1500);
		}
		firstWords[String(rtt)] = list;
	}
	results.firstWordMs = firstWords;
	results.requestsAfterEnter = traces;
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
