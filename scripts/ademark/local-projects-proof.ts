// Projects of this computer (docs/design/local-only-chats.md, phase 4), in the real desktop app
// (hidden window, throwaway profile, ports and database; never your real data):
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/local-projects-proof.ts --out <dir> [--port 19491]
//
// Needs stack.ts running in the same --out (it serves the page and pairs the app). The computer's
// edge address is pointed at a RECORDING server that refuses everything (503) and a scripted model
// server of our own answers. With YTIMESY_LOCAL_ONLY=*:
//   1. "Open a folder on this computer" (the project picker, the app's folder hook answers the
//      dialog) makes a project in the app's store: the page lists it and selects it, the database
//      holds NO new project row, and the page asked the server nothing about a `local-` project id;
//   2. a first message in it (scripted model) is answered, the chat is listed under that project
//      (the store's list carries its id) and in the sidebar under the project's name, and the
//      project filter lists the project;
//   3. the app is quit and relaunched: the project, its filter entry and its chat are still there;
//   4. removing the project from the page (the filter's archive button) takes it out of the store
//      and the chat stays listed (under its folder);
//   5. the recording server saw only presence endpoints (register, claim, local-first, the hub).
// Page screenshots only (CDP). Every step is bounded; the whole run ends in 8 minutes.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import { Cdp, type Launched, launch, pageTarget } from "./lib";
import { startScriptedModel } from "./scripted-model";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "19491" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const port = Number(values.port);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	cookie: string;
	databaseUrl: string;
};
const work = join(out, "local-projects");
const home = join(work, "home");
const shop = join(work, "code", "shop-app");
const profile = join(work, "profile");
const shots = join(work, "shots");
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"], textarea[placeholder^="Message"], textarea')`;
const results: Record<string, unknown> = {};
const launched: Launched[] = [];

const overall = setTimeout(() => {
	console.error("[proof] overall timeout (8 minutes)");
	results.timedOut = true;
	console.log(JSON.stringify(results, null, 1));
	for (const app of launched) app.kill();
	process.exit(2);
}, 480_000);
overall.unref?.();
for (const event of ["uncaughtException", "unhandledRejection"] as const)
	process.on(event, (error) => {
		console.error(`[proof] ${event}:`, error);
		results.crashed = String(error).slice(0, 300);
		console.log(JSON.stringify(results, null, 1));
		for (const app of launched) app.kill();
		process.exit(1);
	});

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
for (const dir of [shop, home, shots]) mkdirSync(dir, { recursive: true });
writeFileSync(join(home, ".gitconfig"), "");
git(shop, "init", "--quiet", "-b", "main");
writeFileSync(join(shop, "README.md"), "# shop app\n");
git(shop, "add", ".");
git(shop, "commit", "--quiet", "-m", "first");

// ---- the recording server that refuses everything the runner asks of "the server"
const seen = new Map<string, number>();
const recorder = createServer((request, response) => {
	const path = new URL(request.url ?? "/", "http://x").pathname;
	const key = `${request.method} ${path}`;
	seen.set(key, (seen.get(key) ?? 0) + 1);
	request.resume();
	request.on("end", () => {
		response.writeHead(503, { "content-type": "application/json" });
		response.end("{}");
	});
});
recorder.on("upgrade", (request, socket) => {
	const key = `UPGRADE ${new URL(request.url ?? "/", "http://x").pathname}`;
	seen.set(key, (seen.get(key) ?? 0) + 1);
	socket.destroy();
});
await new Promise<void>((done) => recorder.listen(0, "127.0.0.1", done));
const recorderUrl = `http://127.0.0.1:${(recorder.address() as { port: number }).port}`;

const model = await startScriptedModel({ decide: () => undefined });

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
async function sendText(c: Cdp, message: string) {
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
			await delay(500);
		}
	}
	return false;
}
async function shot(c: Cdp, name: string) {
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
const start = () => {
	const app = launch({
		profile,
		origin: stack.origin,
		port,
		home,
		modelUrl: model.url,
		extraEnv: {
			YTIMESY_LOCAL_FIRST: "*",
			YTIMESY_LOCAL_ONLY: "*",
			// The Open a folder dialog is answered by this folder (dev hook, never in a packaged app).
			YTIMESY_DEV_ADD_FOLDER: shop,
			YTIMESY_DEV_AUTO_RECOVERY_FILE: join(work, "recovery.txt"),
			YTIMESY_DEV_AUTO_CONFIRM: "1",
			YTIMESY_DEV_HIDE_WINDOW: "1",
		},
	});
	launched.push(app);
	return app;
};
const bridge = <T>(c: Cdp, expression: string) =>
	c.eval<T>(`window.ytimesyDesktop.chats.${expression}`);
const chatsOpen = async (c: Cdp) => {
	for (let i = 0; i < 120; i++) {
		const open = await c
			.eval<boolean>(
				`window.ytimesyDesktop.chats.list().then(r => r.available)`,
			)
			.catch(() => false);
		if (open) return true;
		await delay(500);
	}
	return false;
};

// One short connection per query: another process on this machine can terminate a long one
// ("terminating connection due to administrator command"), and that must not end the proof.
const sql = async (text: string, params: unknown[] = []) => {
	for (let attempt = 0; attempt < 3; attempt++) {
		const client = new pg.Client({ connectionString: stack.databaseUrl });
		client.on("error", () => undefined);
		try {
			await client.connect();
			return (await client.query(text, params)).rows as Record<
				string,
				unknown
			>[];
		} catch {
			await delay(500);
		} finally {
			await client.end().catch(() => undefined);
		}
	}
	return [] as Record<string, unknown>[];
};
const folderProjects = async () =>
	Number(
		(
			await sql("select count(*)::int as n from project where kind = 'folder'")
		)[0]?.n ?? -1,
	);

try {
	// ---- profile: pair with the stack, a model key -------------------------------------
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
		saved.folders = [shop];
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

	// ---- 1. Open a folder in local-only mode ---------------------------------------------
	let app = start();
	let c = await attach();
	await waitFor(c, COMPOSER, 60_000);
	results.storeOpen = await chatsOpen(c);
	results.gate = await c.eval(`window.ytimesyDesktop.chats.state()`);
	const pageCalls: string[] = [];
	c.on("Network.requestWillBeSent", (p) => {
		const u = String(p.request?.url ?? "");
		if (u.startsWith(stack.origin) && !u.includes("/assets/"))
			pageCalls.push(
				`${p.request?.method} ${new URL(u).pathname.slice(0, 80)}${new URL(u).search.slice(0, 120)}`,
			);
	});
	const projectRowsBefore = await folderProjects();
	// A new chat (the sidebar's +): the page opens on a seeded Super agent chat, the picker is in the new chat's composer.
	await waitFor(c, `document.querySelector('.sidebar-section-add')`, 20_000);
	await c.eval(
		`document.querySelector('.sidebar-section-add')?.click()`,
		false,
	);
	await waitFor(c, `document.querySelector('[aria-label="Project"]')`, 20_000);
	await c.eval(
		`document.querySelector('[aria-label="Project"]')?.click()`,
		false,
	);
	results.openFolderShown = await waitFor(
		c,
		`document.querySelector('.open-folder')`,
		20_000,
	);
	await shot(c, "1a-picker");
	await c.eval(`document.querySelector('.open-folder')?.click()`, false);
	results.projectInStore = await (async () => {
		for (let i = 0; i < 60; i++) {
			const list = await bridge<{ projects: { id: string; name: string }[] }>(
				c,
				"projects()",
			);
			if (list.projects.length) return list.projects;
			await delay(500);
		}
		return [];
	})();
	const project = (
		results.projectInStore as { id: string; name: string; y2ChatId?: string }[]
	)[0];
	results.projectName = project?.name;
	// The page lists it and has selected it.
	results.pageSelectedIt = await waitFor(
		c,
		`document.querySelector('[aria-label="Project"]')?.textContent?.includes('shop-app')`,
		20_000,
	);
	await delay(1500);
	await shot(c, "1b-opened");
	results.serverFolderProjectsBefore = projectRowsBefore;
	results.serverFolderProjectsAfter = await folderProjects();
	results.pageCallsAboutLocalProject = pageCalls.filter((call) =>
		call.includes("local-"),
	);
	results.pageCallsAfterOpen = pageCalls.length;

	// ---- 2. a first message in it ----------------------------------------------------------
	await c.eval(
		`(() => { const b = document.querySelector('[data-kind=where-it-runs] button'); if (b) b.click(); })()`,
		false,
	);
	await waitFor(
		c,
		`[...document.querySelectorAll('[role=option]')].some(e=>e.textContent.includes('This computer'))`,
		10_000,
	);
	await c.eval(
		`(() => { const o = [...document.querySelectorAll('[role=option]')].find(e=>e.textContent.includes('This computer')); if (o) o.click(); })()`,
		false,
	);
	await waitFor(c, `document.querySelector('#session-harness-select')`, 15_000);
	await c.eval(
		`document.querySelector('#session-harness-select')?.click()`,
		false,
	);
	await waitFor(
		c,
		`document.querySelector('[data-local-source] [data-model-option]')`,
		15_000,
	);
	await c.eval(
		`document.querySelector('[data-local-source] [data-model-option]')?.click()`,
		false,
	);
	await delay(500);
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	const FIRST = "LOCALPROJECT first message";
	results.firstSent = await sendText(c, FIRST);
	await waitFor(c, `location.pathname.includes('/thread/')`, 30_000);
	const url = await c.eval<string>("location.href", false);
	const chatId = url.split("/thread/")[1]?.split(/[?#]/)[0] ?? "";
	results.chatId = chatId;
	results.firstAnswered = await waitFor(
		c,
		`document.body.innerText.includes('Echo:')`,
		40_000,
	);
	await delay(2500);
	const entry = await c.eval<{ projectId?: string; folder?: string } | null>(
		`window.ytimesyDesktop.chats.list().then(l => { const e = (l.chats||[]).find(x => x.id === ${JSON.stringify(chatId)}); return e ? { projectId: e.projectId ?? null, folder: e.folder ?? null } : null; })`,
	);
	results.entryProject = entry?.projectId ?? null;
	results.entryUnderLocalProject = entry?.projectId === project?.id;
	// The sidebar: a heading named after the project, with the chat under it; the filter lists it.
	results.sidebarHeading = await waitFor(
		c,
		`[...document.querySelectorAll('.sidebar-thread-group-title, .sidebar-thread-filter')].some(e => e.textContent.includes('shop-app'))`,
		20_000,
	);
	await shot(c, "2-first-turn");
	results.pageCallsAfterTurn = pageCalls.filter((call) =>
		call.includes("local-"),
	);
	results.serverFolderProjectsAfterTurn = await folderProjects();
	results.serverChatRowsForChat = Number(
		(
			await sql(
				"select count(*)::int as n from agent_session where id::text = $1",
				[chatId],
			)
		)[0]?.n ?? -1,
	);

	// ---- 3. quit and relaunch: it is all still there ----------------------------------------
	await app.quit();
	app = start();
	c = await attach();
	await waitFor(c, COMPOSER, 60_000);
	results.storeOpenAgain = await chatsOpen(c);
	results.projectsAfterRelaunch = (
		await bridge<{ projects: { id: string }[] }>(c, "projects()")
	).projects.map((p) => p.id);
	results.projectKept = results.projectsAfterRelaunch.length === 1;
	await delay(3000);
	results.filterListsProject = await c.eval<boolean>(
		`(() => { const f = document.querySelector('.sidebar-thread-filter'); if (f) f.click(); return true; })()`,
		false,
	);
	results.filterOption = await waitFor(
		c,
		`[...document.querySelectorAll('[role=option]')].some(e => e.textContent === 'shop-app')`,
		10_000,
	);
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	await shot(c, "3-relaunched");

	// ---- 4. removing the project -------------------------------------------------------------
	const removed = await bridge<boolean>(
		c,
		`removeProject({id: ${JSON.stringify(project?.id ?? "none")}})`,
	);
	results.removed = removed;
	results.projectsAfterRemove = (
		await bridge<{ projects: unknown[] }>(c, "projects()")
	).projects.length;
	results.chatStillListed = await c.eval<boolean>(
		`window.ytimesyDesktop.chats.list().then(l => (l.chats||[]).some(x => x.id === ${JSON.stringify(chatId)} && !x.projectId))`,
	);

	// ---- 5. what the server was asked ----------------------------------------------------------
	results.recorderSaw = Object.fromEntries(seen);
	results.serverFolderProjectsEnd = await folderProjects();
	await app.quit();
} finally {
	clearTimeout(overall);
	for (const app of launched) app.kill();
	recorder.close();
	model.close?.();
	writeFileSync(join(shots, "report.json"), JSON.stringify(results, null, 2));
	console.log(JSON.stringify(results, null, 2));
}
