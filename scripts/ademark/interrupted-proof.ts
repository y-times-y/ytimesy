// Real-Electron proof of an interrupted local turn (hidden window, own ports,
// scripted slow model, CDP screenshots only, no screen capture):
//   1. a chat on this computer starts a turn the model holds for a minute;
//   2. the app is killed with SIGKILL mid-turn;
//   3. the app is relaunched and the chat opened: the page must show the
//      user's message, no Stop button, no "Starting..." spinner, the folder's
//      name (not the opaque `folder:...` id) and no "Connect GitHub" banner;
//      the list and a page read agree; the server's turn is settled;
//   4. a new message continues the chat and is answered.
//
//   node --import tsx scripts/ademark/interrupted-proof.ts --out <dir> [--mode on|off] [--tag before] [--port 48910]
//
// Needs stack.ts running in the same --out (started with --no-local-first for
// --mode off), and ADEMARK_APP / ADEMARK_APP_DIR for the unpackaged app. It
// kills only what it started. Prints one JSON object of facts.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import { Cdp, type Launched, launch, pageTarget } from "./lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		mode: { type: "string", default: "on" },
		tag: { type: "string", default: "run" },
		port: { type: "string", default: "48910" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const on = values.mode !== "off";
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	cookie: string;
	modelUrl: string;
	databaseUrl: string;
};
const port = Number(values.port);
const work = join(out, `interrupted-${values.mode}-${values.tag}`);
const home = join(work, "home");
const repo = join(work, "code", "proof-app");
const bare = join(work, "remote.git");
const profile = join(work, "profile");
const shots = join(work, "shots");
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"], textarea[placeholder^="Message"], textarea')`;
const MESSAGE = "INTERRUPT-TEST message before the crash";
const FOLLOW_UP = "INTERRUPT-FOLLOW-UP after the crash";
const ANSWER = "Hello there, friend.";
const results: Record<string, unknown> = { mode: values.mode };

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
mkdirSync(repo, { recursive: true });
mkdirSync(bare, { recursive: true });
mkdirSync(home, { recursive: true });
mkdirSync(shots, { recursive: true });
writeFileSync(join(home, ".gitconfig"), "");
git(bare, "init", "--quiet", "--bare", "-b", "main");
git(repo, "init", "--quiet", "-b", "main");
writeFileSync(join(repo, "README.md"), "# proof app\n");
git(repo, "add", ".");
git(repo, "commit", "--quiet", "-m", "first");
git(repo, "remote", "add", "origin", "https://github.com/acme/app.git");
git(repo, "config", `url.${bare}.insteadOf`, "https://github.com/acme/app.git");
git(repo, "push", "--quiet", "origin", "main");

writeFileSync(join(out, "model-script.json"), "{}");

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
const enter = async (c: Cdp) => {
	await c.eval(`${COMPOSER}?.focus()`, false);
	await press(c, { key: "Enter", code: "Enter", vk: 13 });
};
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
	const shown = `document.body.innerText.includes(${JSON.stringify(message)})`;
	for (let attempt = 0; attempt < 6; attempt++) {
		await waitFor(c, COMPOSER, 15_000);
		await c.eval(`${COMPOSER}.focus()`, false);
		if ((await c.eval<string>(`${COMPOSER}.value`, false)) !== message) {
			await c.eval(`${COMPOSER}.select()`, false);
			await c.send("Input.insertText", { text: message });
			await delay(300);
			if ((await c.eval<string>(`${COMPOSER}.value`, false)) !== message)
				continue;
		}
		await enter(c);
		if (await waitFor(c, shown, 3000)) return true;
	}
	return false;
}
async function shot(c: Cdp, name: string) {
	const { data } = await c.send<{ data: string }>("Page.captureScreenshot", {
		format: "png",
	});
	writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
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
const start = () => {
	const app = launch({
		profile,
		origin: stack.origin,
		port,
		home,
		modelUrl: stack.modelUrl,
		extraEnv: {
			...(on ? { YTIMESY_LOCAL_FIRST: "*" } : {}),
			YTIMESY_DEV_AUTO_RECOVERY_FILE: join(work, "recovery.txt"),
			YTIMESY_DEV_AUTO_CONFIRM: "1",
			YTIMESY_DEV_HIDE_WINDOW: "1",
		},
	});
	launched.push(app);
	return app;
};

const db = new pg.Client({ connectionString: stack.databaseUrl });
await db.connect();
const serverView = async (id: string) =>
	(
		await db.query(
			`select turn_status, content_home,
			 (select state from api_turn t where t.session_id=s.id order by created_at desc limit 1) as last_turn,
			 (select count(*)::int from agent_session_item i where i.session_id=s.id) as items
			 from agent_session s where id=$1`,
			[id],
		)
	).rows[0];

/** What the open page shows, as a person would read it. */
const PAGE_FACTS = `(() => {
	const text = document.body.innerText;
	const buttons = [...document.querySelectorAll('button')];
	const label = (b) => (b.getAttribute('aria-label') || b.textContent || '').trim();
	return {
		hasStop: buttons.some((b) => /^stop/i.test(label(b))),
		starting: /Starting/.test(text),
		// In the timeline, not the header's title.
		userMessage: [...document.querySelectorAll('[data-role=user]')].some((e) => (e.textContent || '').includes(${JSON.stringify(MESSAGE)})),
		folderOpaque: /folder:[0-9a-f]{8}/.test(text),
		folderName: text.includes('proof-app'),
		githubBanner: /connect github/i.test(text),
		stoppedNotice: Boolean(document.querySelector('[data-kind=stopped]')),
	};
})()`;
const pageFacts = (c: Cdp) => c.eval<Record<string, boolean>>(PAGE_FACTS);

try {
	// ---- profile: pair, key, folder ------------------------------------------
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
		const file = join(profile, "local-chats.json");
		const saved = JSON.parse(readFileSync(file, "utf8"));
		saved.folders = [repo];
		writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
	}

	// ---- 1. a turn the model holds for a minute ------------------------------
	writeFileSync(join(out, "model-delay-ms"), "60000");
	let app = start();
	let c = await attach();
	await waitFor(c, COMPOSER, 60_000);
	await delay(2500);
	for (let i = 0; i < 120; i++) {
		const open = on
			? await c
					.eval<boolean>(
						`window.ytimesyDesktop.chats.list().then(r => r.available)`,
					)
					.catch(() => false)
			: true;
		if (open) break;
		await delay(500);
	}
	await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
	await chooseLocal(c);
	results.sent = await sendText(c, MESSAGE);
	await waitFor(c, `location.pathname.includes('/thread/')`, 30_000);
	const url = await c.eval<string>("location.href", false);
	const chatId = url.split("/thread/")[1]?.split(/[?#]/)[0] ?? "";
	results.chatId = chatId;
	await delay(6000);
	results.duringTurn = await pageFacts(c);
	await shot(c, "1-running");
	results.serverBeforeKill = await serverView(chatId);

	// ---- 2. kill -9 mid-turn --------------------------------------------------
	app.kill();
	c.close();
	await delay(3000);

	// ---- 3. relaunch, open the chat -------------------------------------------
	writeFileSync(join(out, "model-delay-ms"), "0");
	app = start();
	c = await attach();
	await waitFor(
		c,
		`window.ytimesyDesktop?.chats || window.ytimesyDesktop`,
		60_000,
	);
	await delay(7000);
	if (on) {
		results.listState = await c
			.eval<string>(
				`window.ytimesyDesktop.chats.list().then(r => (r.chats||[]).find(x => x.id === ${JSON.stringify(chatId)})?.state ?? 'none')`,
			)
			.catch((e) => String(e));
	}
	if (on) {
		results.bridge = await c
			.eval(
				`(async () => { const l = await window.ytimesyDesktop.chats.list(); const e = (l.chats||[]).find(x => x.id === ${JSON.stringify(chatId)}); const p = await window.ytimesyDesktop.chats.page({chatId: ${JSON.stringify(chatId)}}); return { entry: e && { state: e.state, complete: e.complete, folder: e.folder }, page: p.local ? { items: p.items.map(i => i.kind), turnStatus: p.turnStatus } : p }; })()`,
			)
			.catch((e) => String(e));
	}
	const calls: string[] = [];
	const logs: string[] = [];
	await c.send("Runtime.enable");
	c.on("Runtime.consoleAPICalled", (p) =>
		logs.push(
			`${p.type}: ${(p.args ?? [])
				.map((a: any) => a.value ?? a.description ?? "")
				.join(" ")
				.slice(0, 200)}`,
		),
	);
	c.on("Runtime.exceptionThrown", (p) =>
		logs.push(
			`exception: ${String(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text).slice(0, 300)}`,
		),
	);
	c.on("Network.requestWillBeSent", (p) => {
		const u = String(p.request?.url ?? "");
		if (u.includes("_serverFn"))
			calls.push(u.split("_serverFn/")[1]?.slice(0, 40) ?? u);
	});
	await c.send("Page.navigate", { url: `${stack.origin}/thread/${chatId}` });
	await waitFor(c, `document.body.innerText.length > 50`, 60_000);
	await delay(5000);
	results.afterRelaunch = await pageFacts(c);
	results.serverFnCalls = calls.length;
	results.consoleLogs = logs.slice(0, 20);
	results.dbg = await c.eval(`JSON.stringify(window.__dbg ?? null)`);
	results.ls = await c.eval(
		`JSON.stringify((window.__ls ?? []).map(s => s.slice(0, 60)))`,
	);
	results.timelineText = await c.eval<string>(
		`document.body.innerText.slice(0, 400)`,
	);
	await shot(c, "2-after-relaunch");
	results.serverAfterRelaunch = await serverView(chatId);

	// The same chat opened from the sidebar of a cold start (an in-app open).
	await c.send("Page.navigate", { url: `${stack.origin}/` });
	await waitFor(
		c,
		`document.body.innerText.includes('INTERRUPT-TEST')`,
		60_000,
	);
	await delay(3000);
	results.clickedSidebar = await c.eval<boolean>(
		`(() => { const el = [...document.querySelectorAll('a, button, [role=link]')].find((e) => (e.textContent || '').includes('INTERRUPT-TEST') && !e.closest('textarea')); if (!el) return false; el.click(); return true; })()`,
		false,
	);
	await delay(5000);
	results.afterSidebarOpen = await pageFacts(c);
	await shot(c, "2b-after-sidebar-open");

	// ---- 4. the chat continues -------------------------------------------------
	results.followUpSent = await sendText(c, FOLLOW_UP);
	results.sendButtons = await c.eval(
		`JSON.stringify([...document.querySelectorAll('button')].filter(b => b.closest('form, [data-composer]') || /send/i.test(b.getAttribute('aria-label')||'')).map(b => [b.getAttribute('aria-label'), b.type, b.disabled]))`,
	);
	await delay(4000);
	results.composerAfterEnter = await c.eval<string>(`${COMPOSER}?.value`);
	results.alerts = await c.eval<string>(
		`JSON.stringify([...document.querySelectorAll('[role=alert], [role=status], [data-sonner-toast]')].map(e => e.textContent.slice(0, 200)))`,
	);
	results.followUpAnswered = await waitFor(
		c,
		`document.body.innerText.includes(${JSON.stringify(ANSWER)})`,
		60_000,
	);
	await delay(4000);
	await shot(c, "3-continued");
	results.afterContinue = await pageFacts(c);
	results.serverAfterContinue = await serverView(chatId);
	console.log(JSON.stringify(results, null, 1));
	await app.quit();
} finally {
	await db.end().catch(() => undefined);
	for (const app of launched) app.kill();
}
process.exit(0);
