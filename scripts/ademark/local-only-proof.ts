// Local-only chats (docs/design/local-only-chats.md, phase 2), in the real desktop app (hidden
// window, throwaway profile, ports and database; never your real data):
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/local-only-proof.ts --out <dir> [--port 19490] [--mode on|off]
//
// Needs stack.ts running in the same --out (it serves the page and pairs the app). The computer's
// edge address is then pointed at a RECORDING server that refuses everything (503), the page is put
// offline, and a scripted model server of our own answers. With --mode on (YTIMESY_LOCAL_ONLY=*):
//   1. a new chat on this computer: the first message is answered, and the chat is in the store and
//      the list (folder, no project);
//   2. a follow-up (a second turn) is answered;
//   3. a slow turn is stopped from the page's own bridge (Stop): it ends stopped, a message waiting
//      behind it is dropped, nothing starts by itself;
//   4. a turn is killed with SIGKILL mid-run; the relaunched app shows the notice
//      "Interrupted when ytimesy closed. Send a message to continue." and the chat continues;
//   5. the recording server saw NO per-turn endpoint (start, renew, checkpoint, progress,
//      finalize, history, port, reserve, cancel, socket, model) and no registration after the
//      relaunch: only the presence ones (register, claim, local-first, the hub).
// With --mode off the same first message goes the old way (the server is unreachable, so it is
// refused): the flag changes nothing for a user without it. Page screenshots only (CDP).

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { TURN_BOX_PATHS } from "../../src/domain/turn-box-protocol";
import { Cdp, type Launched, launch, pageTarget } from "./lib";
import { startScriptedModel } from "./scripted-model";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		mode: { type: "string", default: "on" },
		port: { type: "string", default: "19490" },
		// Stop after a step ("second"): a short diagnostic run, not a full attempt.
		until: { type: "string" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const on = values.mode !== "off";
const port = Number(values.port);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	cookie: string;
};
const work = join(out, `local-only-${values.mode}`);
const home = join(work, "home");
const repo = join(work, "code", "proof-app");
const profile = join(work, "profile");
const shots = join(work, "shots");
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"], textarea[placeholder^="Message"], textarea')`;
const results: Record<string, unknown> = { mode: values.mode };
// The whole proof is bounded: past four minutes it reports what it has and ends.
const overall = setTimeout(() => {
	console.error("[proof] overall timeout (6 minutes)");
	results.timedOut = true;
	console.log(JSON.stringify(results, null, 1));
	for (const app of launched) app.kill();
	process.exit(2);
}, 360_000);
overall.unref?.();

const gitEnv = {
	...process.env,
	HOME: home,
	GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
	GIT_AUTHOR_NAME: "Proof",
	GIT_AUTHOR_EMAIL: "proof@example.com",
	GIT_COMMITTER_NAME: "Proof",
	GIT_COMMITTER_EMAIL: "proof@example.com",
};
const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, env: gitEnv, encoding: "utf8" }).trim();
rmSync(work, { recursive: true, force: true });
for (const dir of [repo, home, shots]) mkdirSync(dir, { recursive: true });
writeFileSync(join(home, ".gitconfig"), "");
git(repo, "init", "--quiet", "-b", "main");
writeFileSync(join(repo, "README.md"), "# proof app\n");
git(repo, "add", ".");
git(repo, "commit", "--quiet", "-m", "first");

// ---- the recording server that refuses everything the runner asks of "the server"
const seen = new Map<string, number>();
/** What each presence heartbeat told "the server" (text), to check no folder name or path is in it. */
const registerBodies: string[] = [];
const recorder = createServer((request, response) => {
	const path = new URL(request.url ?? "/", "http://x").pathname;
	const key = `${request.method} ${path}`;
	seen.set(key, (seen.get(key) ?? 0) + 1);
	const chunks: Buffer[] = [];
	request.on("data", (chunk) => chunks.push(chunk as Buffer));
	request.on("end", () => {
		if (path === TURN_BOX_PATHS.deviceRegister)
			registerBodies.push(Buffer.concat(chunks).toString());
		response.writeHead(503, { "content-type": "application/json" });
		response.end("{}");
	});
});
recorder.on("upgrade", (request, socket) => {
	const path = new URL(request.url ?? "/", "http://x").pathname;
	const key = `UPGRADE ${path}`;
	seen.set(key, (seen.get(key) ?? 0) + 1);
	socket.destroy();
});
await new Promise<void>((done) => recorder.listen(0, "127.0.0.1", done));
const recorderUrl = `http://127.0.0.1:${(recorder.address() as { port: number }).port}`;

// ---- our own scripted model: echoes, or holds a long command on a keyword
let slowCalls = 0;
let killCalls = 0;
let moveCalls = 0;
const model = await startScriptedModel({
	// A slow command once per keyword (a later request in a chat that holds the stand-in
	// result of an earlier stopped command answers in text).
	decide: ({ text }) => {
		const slow = /SLOW/.test(text) && slowCalls++ === 0;
		const kill = /KILLME/.test(text) && killCalls++ === 0;
		// The agent asks to move the chat to the cloud (the tool must refuse, in one line).
		if (/MOVETOCLOUD/.test(text) && moveCalls++ === 0)
			return {
				tool: { name: "move_to_cloud", input: { action: "plan" } },
				delayMs: 0,
			};
		return slow || kill
			? { tool: { name: "bash", input: { command: "sleep 120" } }, delayMs: 0 }
			: undefined;
	},
});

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
	await c.eval(
		`[...document.querySelectorAll('[role=option]')].find(e=>e.textContent.includes('This computer')).click()`,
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
	await waitFor(c, `document.querySelector('[data-kind=local-folder]')`);
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
}
async function sendText(c: Cdp, message: string) {
	console.error(`[proof] send: ${message.slice(0, 40)}`);
	const shown = `document.body.innerText.includes(${JSON.stringify(message)})`;
	for (let attempt = 0; attempt < 8; attempt++) {
		try {
			await waitFor(c, COMPOSER, 15_000);
			await c.eval(`${COMPOSER}?.focus()`, false);
			if ((await c.eval<string>(`${COMPOSER}?.value`, false)) !== message) {
				await c.eval(`${COMPOSER}?.select()`, false);
				await c.send("Input.insertText", { text: message });
				await delay(300);
				if ((await c.eval<string>(`${COMPOSER}?.value`, false)) !== message)
					continue;
			}
			await c.eval(`${COMPOSER}?.focus()`, false);
			await press(c, { key: "Enter", code: "Enter", vk: 13 });
			if (await waitFor(c, shown, 3000)) return true;
		} catch {
			// The page re-rendered between two reads: try again.
			await delay(500);
		}
	}
	return false;
}
/** A hidden window can leave a screenshot waiting forever: it is best effort, 8 seconds at most. */
async function shot(c: Cdp, name: string) {
	console.error(`[proof] shot: ${name}`);
	try {
		const { data } = await Promise.race([
			c.send<{ data: string }>("Page.captureScreenshot", { format: "png" }),
			delay(8000).then(() => {
				throw new Error("screenshot timed out");
			}),
		]);
		writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
	} catch (error) {
		console.error(
			`[proof] shot ${name} skipped: ${String(error).slice(0, 80)}`,
		);
	}
}
async function attach() {
	const target = await pageTarget(port, 90_000, (u) =>
		u.startsWith(stack.origin),
	);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Network.enable");
	return c;
}
const launched: Launched[] = [];
// A failure ends the whole run, apps included: no hidden app is left holding the profile.
for (const event of ["uncaughtException", "unhandledRejection"] as const)
	process.on(event, (error) => {
		console.error(`[proof] ${event}:`, error);
		for (const app of launched) app.kill();
		process.exit(1);
	});
const start = () => {
	const app = launch({
		profile,
		origin: stack.origin,
		port,
		home,
		modelUrl: model.url,
		extraEnv: {
			YTIMESY_LOCAL_FIRST: "*",
			...(on ? { YTIMESY_LOCAL_ONLY: "*" } : {}),
			YTIMESY_DEV_AUTO_RECOVERY_FILE: join(work, "recovery.txt"),
			YTIMESY_DEV_AUTO_CONFIRM: "1",
			YTIMESY_DEV_HIDE_WINDOW: "1",
		},
	});
	launched.push(app);
	return app;
};
const bridgeEntry = (c: Cdp, chatId: string) =>
	c.eval(
		`window.ytimesyDesktop.chats.list().then(l => { const e = (l.chats||[]).find(x => x.id === ${JSON.stringify(chatId)}); return e ? { state: e.state, folder: e.folder, projectId: e.projectId ?? null, complete: e.complete } : null; })`,
	);
/** The chat as the app's store reads it: its newest items, as kind and a short text. */
const itemsOf = (c: Cdp, chatId: string) =>
	c.eval(
		`window.ytimesyDesktop.chats.page({chatId: ${JSON.stringify(chatId)}}).then(p => p.local ? { turnStatus: p.turnStatus, items: p.items.slice(-6).map(i => i.kind + ': ' + String(i.message ?? i.text ?? i.notice ?? '').slice(0, 80)) } : p)`,
	);
const pageText = (c: Cdp) =>
	c.eval<string>(`document.body.innerText.slice(0, 4000)`, false);

try {
	// ---- profile: pair with the stack, key, folder --------------------------------
	{
		const app = start();
		const c = await attach();
		await c.send("Network.setCookie", {
			name: "better-auth.session_token",
			value: stack.cookie,
			url: stack.origin,
			httpOnly: true,
			expires: Math.floor(Date.now() / 1000) + 86400,
		});
		await c.send("Page.navigate", { url: stack.origin });
		await waitFor(c, `document.body.innerText.includes('Continue')`, 60_000);
		await c
			.eval(
				`(() => { const b=[...document.querySelectorAll('button')].find(e=>e.textContent.trim()==='Continue'); if (b) b.click(); })()`,
				false,
			)
			.catch(() => undefined);
		for (let i = 0; ; i++) {
			const st = await c
				.eval<{ paired: boolean }>(`window.ytimesyDesktop.local.status()`)
				.catch(() => ({ paired: false }));
			if (st.paired) break;
			if (i > 120) throw new Error("the app never paired itself");
			await delay(500);
		}
		await c.eval(
			`window.ytimesyDesktop.local.setModelKey('anthropic','sk-ant-proof-key')`,
		);
		await delay(1500);
		await app.quit();
		// From now on the computer's edge is the recording server: nothing answers it.
		const file = join(profile, "local-chats.json");
		const saved = JSON.parse(readFileSync(file, "utf8"));
		saved.folders = [repo];
		const repoint = (value: unknown): void => {
			if (!value || typeof value !== "object") return;
			for (const [key, inner] of Object.entries(value)) {
				if (key === "edgeUrl" && typeof inner === "string")
					(value as Record<string, unknown>)[key] = recorderUrl;
				else repoint(inner);
			}
		};
		repoint(saved);
		writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
	}
	seen.clear();

	// ---- 1. a new chat, with the server unreachable ---------------------------------
	let app = start();
	let c = await attach();
	await waitFor(c, COMPOSER, 60_000);
	await delay(2500);
	for (let i = 0; i < 120; i++) {
		const open = await c
			.eval<boolean>(
				`window.ytimesyDesktop.chats.list().then(r => r.available)`,
			)
			.catch(() => false);
		if (open) break;
		await delay(500);
	}
	const pageCalls: string[] = [];
	c.on("Network.requestWillBeSent", (p) => {
		const u = String(p.request?.url ?? "");
		if (u.startsWith(stack.origin) && !u.includes("/assets/"))
			pageCalls.push(
				`${p.request?.method} ${new URL(u).pathname.slice(0, 80)}`,
			);
	});
	await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
	await chooseLocal(c);
	const FIRST = "LOCALONLY first message";
	results.firstSent = await sendText(c, FIRST);
	await waitFor(c, `location.pathname.includes('/thread/')`, 20_000);
	const url = await c.eval<string>("location.href", false);
	const chatId = url.split("/thread/")[1]?.split(/[?#]/)[0] ?? "";
	results.chatId = chatId;
	// The scripted model echoes the last user text of its request (the first request's is the repository note).
	results.firstAnswered = await waitFor(
		c,
		`document.body.innerText.includes('Echo:')`,
		40_000,
	);
	await delay(1500);
	results.entryAfterFirst = await bridgeEntry(c, chatId);
	await shot(c, "1-first-turn");
	// The runner never reaches the server (its edge address is the refusing recorder). The page
	// stays online: the window is the web app served by the stack, and a page the desktop could
	// not load would show the app's own "Can't reach ytimesy" screen and take the bridge away.

	// ---- 2. a second turn -------------------------------------------------------------
	const SECOND = "LOCALONLY second message";
	results.secondSent = await sendText(c, SECOND);
	results.secondAnswered = await waitFor(
		c,
		`document.body.innerText.includes('Echo: ${SECOND}')`,
		40_000,
	);
	await shot(c, "2-second-turn");
	if (values.until === "second") {
		results.diagSecond = {
			modelRequests: model.requests.map(
				(r) =>
					`${String(r.lastUser ?? "").slice(0, 30)} -> ${r.answered ?? ""}`,
			),
			items: await itemsOf(c, chatId).catch((e) => String(e)),
			entry: await bridgeEntry(c, chatId).catch((e) => String(e)),
			queued: await c
				.eval(
					`window.ytimesyDesktop.chats.queued({chatId: ${JSON.stringify(chatId)}}).then(q => q.length)`,
				)
				.catch((e) => String(e)),
			pageTail: (await pageText(c)).slice(-600),
		};
		console.log(JSON.stringify(results, null, 1));
		for (const app of launched) app.kill();
		process.exit(0);
	}

	// ---- 3. Stop: a slow turn, a message behind it, then the Stop ---------------------
	const SLOW = "LOCALONLY SLOW command";
	results.slowSent = await sendText(c, SLOW);
	await delay(4000);
	const BEHIND = "LOCALONLY waiting message";
	await sendText(c, BEHIND).catch(() => false);
	await delay(1500);
	results.queuedBeforeStop = await c.eval(
		`window.ytimesyDesktop.chats.queued({chatId: ${JSON.stringify(chatId)}}).then(q => q.length)`,
	);
	await shot(c, "3a-before-stop");
	// The person's own Stop: the page's Stop button (not the bridge call).
	results.stopClicked = await c.eval<boolean>(
		`(() => { const b = document.querySelector('button[aria-label="Stop"]'); if (!b) return false; b.click(); return true; })()`,
		false,
	);
	results.stopLineShown = await waitFor(
		c,
		`document.body.innerText.includes('You stopped the run')`,
		20_000,
	);
	// The dropped message leaves the chat (no "Queued in this chat" line stays behind).
	results.queuedLineGone = await waitFor(
		c,
		`!document.body.innerText.includes('Queued in this chat')`,
		10_000,
	);
	await shot(c, "3b-after-drop");
	await delay(3000);
	results.entryAfterStop = await bridgeEntry(c, chatId);
	results.queuedAfterStop = await c.eval(
		`window.ytimesyDesktop.chats.queued({chatId: ${JSON.stringify(chatId)}}).then(q => q.length)`,
	);
	results.itemsAfterStop = await itemsOf(c, chatId);
	results.modelCallsAfterStop = model.requests.length;
	await delay(8000);
	// Nothing started by itself behind the Stop.
	results.modelCallsLater = model.requests.length;
	await shot(c, "3-stopped");

	// ---- 4. a turn killed mid-run, the app relaunched ----------------------------------
	results.killSent = await sendText(c, "LOCALONLY KILLME now");
	await delay(4000);
	app.kill();
	c.close();
	await delay(3000);
	// What the first run asked, kept; the relaunch is counted on its own.
	const firstRun = new Map(seen);
	seen.clear();
	app = start();
	c = await attach();
	await waitFor(c, `window.ytimesyDesktop?.chats`, 60_000);
	await delay(8000);
	await c.send("Page.navigate", { url: `${stack.origin}/` });
	await waitFor(c, `document.body.innerText.length > 50`, 60_000);
	await delay(5000);
	// Open the chat the way a person does: its row in the sidebar (a chat with no server
	// record has no web address of its own).
	const rowOf = `[...document.querySelectorAll('.sidebar-chat-row')].find(r => r.querySelector('.sidebar-chat-title')?.textContent === 'LOCALONLY first message')?.querySelector('button.sidebar-chat')`;
	results.rowFound = await waitFor(c, `Boolean(${rowOf})`, 30_000);
	await c.eval(`(${rowOf})?.click()`, false);
	await waitFor(
		c,
		`document.body.innerText.includes('LOCALONLY KILLME now')`,
		30_000,
	);
	await delay(2000);
	results.afterKillEntry = await bridgeEntry(c, chatId);
	results.itemsAfterKill = await itemsOf(c, chatId);
	results.interruptedNotice = /Interrupted when ytimesy closed/i.test(
		JSON.stringify(results.itemsAfterKill) + (await pageText(c)),
	);
	results.relaunchRecorder = Object.fromEntries(seen);
	await shot(c, "4-after-kill");
	const AFTER = "LOCALONLY after the crash";
	results.afterKillSent = await sendText(c, AFTER);
	results.afterKillAnswered = await waitFor(
		c,
		// The interrupted message is put back in the composer, so the echo carries both.
		`/Echo: [^\\n]*after the crash/.test(document.body.innerText)`,
		40_000,
	);
	await shot(c, "5-continued");

	// ---- 6. move_to_cloud with the flag on: a clear short refusal, not silence ---------
	const MOVE = "LOCALONLY MOVETOCLOUD please";
	results.moveSent = await sendText(c, MOVE);
	await waitFor(
		c,
		`document.body.innerText.includes('Echo: ${MOVE}') || document.body.innerText.includes('not available')`,
		40_000,
	);
	await delay(2500);
	// Every item of the chat: the tool call is not always among the last few.
	const moveItemsRaw = (await c.eval<unknown>(
		`window.ytimesyDesktop.chats.page({chatId: ${JSON.stringify(chatId)}}).then(p => JSON.stringify(p.items.filter(i => i.kind === 'dynamicToolCall' && i.tool === 'move_to_cloud')))`,
		false,
	)) as unknown;
	const moveItems =
		typeof moveItemsRaw === "string"
			? moveItemsRaw
			: JSON.stringify(moveItemsRaw);
	results.moveToolItems = moveItems.slice(0, 600);
	// The page must not claim the chat moved: no 'Now running in the cloud' toast.
	results.movedToastShown = await c.eval<boolean>(
		`document.body.innerText.includes('Now running in the cloud')`,
		false,
	);
	results.moveToolLine =
		/Move to cloud is not available for chats that stay on this computer yet\./.exec(
			moveItems,
		)?.[0] ?? null;
	await shot(c, "6-move-refused");

	// ---- 5. what the server was asked ---------------------------------------------------
	const presence = new Set([
		TURN_BOX_PATHS.deviceRegister,
		TURN_BOX_PATHS.deviceClaim,
		TURN_BOX_PATHS.deviceLocalFirst,
		"/box/v1/device/hub",
	]);
	const all: Record<string, number> = {};
	for (const log of [firstRun, seen])
		for (const [key, count] of log) all[key] = (all[key] ?? 0) + count;
	results.recorderAll = all;
	results.recorderTurnEndpoints = Object.keys(all).filter((key) => {
		const path = key.split(" ").slice(1).join(" ");
		return (
			path.startsWith("/box/v1/") &&
			!presence.has(path) &&
			!path.startsWith("/box/v1/link")
		);
	});
	results.pageServerCalls = pageCalls;
	results.modelRequests = model.requests.map((r) => r.lastUser.slice(0, 40));
	results.listedChats = await c
		.eval(
			`window.ytimesyDesktop.chats.list().then(l => (l.chats || []).map(x => x.id.slice(0, 8) + ':' + x.state))`,
		)
		.catch(() => null);
	// Nothing about the folder reached "the server" in any heartbeat.
	results.heartbeats = registerBodies.length;
	results.folderInHeartbeat = registerBodies.some(
		(body) => body.includes(repo) || body.includes("proof-app"),
	);
	console.log(JSON.stringify(results, null, 1));
	writeFileSync(join(work, "report.json"), JSON.stringify(results, null, 1));
	await app.quit();
} finally {
	for (const app of launched) app.kill();
	await model.stop().catch(() => undefined);
	recorder.close();
}
process.exit(0);
