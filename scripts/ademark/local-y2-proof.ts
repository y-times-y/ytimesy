// The computer Y2 (Super agent) of a project of this computer (docs/design/local-only-chats.md,
// phase 4), in the real desktop app (hidden window, throwaway profile, ports and database; never
// your real data):
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/local-y2-proof.ts --out <dir> [--port 19493]
//
// Needs stack.ts running in the same --out. The computer's edge address is pointed at a RECORDING
// server that refuses everything (503) and a scripted model server of our own answers. With
// YTIMESY_LOCAL_ONLY=*:
//   1. "Open a folder" makes a project in the store; its Y2 is listed as a Super agent row (the
//      store lists it, the sidebar shows it) before any message;
//   2. a first message in the project, from the new-chat picker with a LOCAL model, is answered and
//      the chat is listed under the project;
//   3. the Y2 is opened and sent a message (the scripted model calls its `threads` tool): the tool
//      result the model gets holds the local thread's title, and the Y2 answers;
//   4. the database holds no session row for the Y2 or any chat of it, and no folder project row;
//   5. the app is quit and relaunched: the Y2 row, its history and the project are still there;
//   6. the recording server saw only presence endpoints (register, claim, hub).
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
		port: { type: "string", default: "19493" },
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
const work = join(out, "local-y2");
const home = join(work, "home");
const shop = join(work, "code", "shop-app");
const profile = join(work, "profile");
const shots = join(work, "shots");
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"], textarea[placeholder^="Message"], textarea')`;
const results: Record<string, unknown> = {};
const consoleLines: string[] = [];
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

let listCalls = 0;
const MODEL_ROUTE = "local/anthropic/claude-sonnet-5-5";
const model = await startScriptedModel({
	// The Y2 asks for its project's threads once (its `threads` tool); then it answers in text.
	decide: ({ text, sawToolResult }) =>
		/LISTTHREADS/.test(text) && !sawToolResult && listCalls++ === 0
			? { tool: { name: "threads", input: {} }, delayMs: 0 }
			: undefined,
	needles: ["LOCALPROJECT first message"],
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
export async function sendText(c: Cdp, message: string) {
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
	await c.send("Runtime.enable");
	c.on("Runtime.consoleAPICalled", (p) => {
		if (p.type === "error" || p.type === "warning")
			consoleLines.push(
				`${p.type}: ${(p.args ?? [])
					.map((a: { value?: unknown; description?: string }) =>
						String(a.value ?? a.description ?? ""),
					)
					.join(" ")
					.slice(0, 240)}`,
			);
	});
	c.on("Runtime.exceptionThrown", (p) =>
		consoleLines.push(
			`exception: ${String(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text ?? "").slice(0, 240)}`,
		),
	);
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

	// ---- 1. a project of this computer, made through the app's own bridge (the picker's call) -----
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
	const added = await bridge<{ id: string; name: string; y2ChatId: string }>(
		c,
		`addProject({ folder: ${JSON.stringify(shop)} })`,
	);
	results.projectInStore = added;
	const project = added;
	results.projectName = project?.name;
	// The page lists projects of the store when it loads: reload it.
	await c.send("Page.navigate", { url: stack.origin });
	await waitFor(c, COMPOSER, 60_000);
	await delay(4000);
	results.serverFolderProjectsBefore = projectRowsBefore;
	results.serverFolderProjectsAfter = await folderProjects();

	// ---- 2. a thread in the project (the page's own send), then its Y2 row --------------------------
	const THREAD = crypto.randomUUID();
	const FIRST = "LOCALPROJECT first message";
	results.firstSend = await c.eval(
		`window.ytimesyDesktop.chats.send(${JSON.stringify({
			chatId: THREAD,
			newChat: { projectId: project.id, folder: shop },
			text: FIRST,
			modelId: MODEL_ROUTE,
			clientTurnId: crypto.randomUUID(),
			messageId: crypto.randomUUID(),
		})})`,
	);
	results.firstAnswered = await (async () => {
		for (let i = 0; i < 120; i++) {
			const state = await c
				.eval<string>(
					`window.ytimesyDesktop.chats.list().then(r => r.chats.find(x => x.id === ${JSON.stringify(THREAD)})?.state ?? 'none')`,
				)
				.catch(() => "none");
			if (state === "idle") return true;
			await delay(500);
		}
		return false;
	})();
	results.threadListed = await c.eval(
		`window.ytimesyDesktop.chats.list().then(l => { const e = (l.chats||[]).find(x => x.id === ${JSON.stringify(THREAD)}); return e ? { projectId: e.projectId ?? null, role: e.role ?? null, title: e.title } : null; })`,
	);
	results.threadUnderProject =
		(results.threadListed as { projectId?: string } | null)?.projectId ===
		project.id;
	await c.send("Page.navigate", { url: stack.origin });
	await waitFor(c, COMPOSER, 60_000);
	await delay(4000);
	const Y2ROW = `[...document.querySelectorAll('.sidebar-y2-row')].find(r => r.textContent.includes('shop-app'))`;
	results.y2RowShown = await waitFor(c, Y2ROW, 30_000);
	results.y2RowText = await c.eval<string>(
		`(${Y2ROW})?.textContent ?? ''`,
		false,
	);
	results.y2InStore = await c.eval(
		`window.ytimesyDesktop.chats.list().then(l => (l.chats||[]).filter(x => x.role === 'y2').map(x => ({ id: x.id, projectId: x.projectId ?? null, title: x.title })))`,
	);
	results.sidebarHeading = await waitFor(
		c,
		`[...document.querySelectorAll('.sidebar-thread-group-title, .sidebar-thread-filter')].some(e => e.textContent.includes('shop-app'))`,
		20_000,
	);
	await shot(c, "2-y2-row");

	// ---- 3. the Y2: open it in the page, then ask it (the app's send) --------------------------------
	await c.eval(`(${Y2ROW})?.querySelector('.sidebar-chat')?.click()`, false);
	await waitFor(c, `location.pathname.includes('${project.y2ChatId}')`, 20_000);
	results.y2Opened = await c.eval<string>("location.pathname", false);
	await delay(2000);
	await shot(c, "3a-y2-open");
	const ASK = "LISTTHREADS what is going on in this project?";
	results.y2Send = await c.eval(
		`window.ytimesyDesktop.chats.send(${JSON.stringify({
			chatId: project.y2ChatId,
			newChat: { projectId: project.id, folder: shop },
			text: ASK,
			modelId: MODEL_ROUTE,
			clientTurnId: crypto.randomUUID(),
			messageId: crypto.randomUUID(),
		})})`,
	);
	results.y2Answered = await (async () => {
		for (let i = 0; i < 160; i++) {
			const page = await c
				.eval<{
					local?: boolean;
					items?: { kind: string; text?: string }[];
					turnStatus?: string;
				}>(
					`window.ytimesyDesktop.chats.page({ chatId: ${JSON.stringify(project.y2ChatId)} })`,
				)
				.catch(() => null);
			if (
				page?.local &&
				page.turnStatus !== "running" &&
				page.items?.some((item) => item.kind === "agentMessage")
			)
				return page.items.map(
					(item) => `${item.kind}:${(item.text ?? "").slice(0, 60)}`,
				);
			await delay(500);
		}
		return false;
	})();
	results.threadsToolCalled = listCalls;
	results.modelSawLocalThread = model.requests.some(
		(request) =>
			(request.seen ?? []).includes("LOCALPROJECT first message") &&
			request.sawToolResult,
	);
	results.y2ToolItems = await c.eval(
		`window.ytimesyDesktop.chats.page({ chatId: ${JSON.stringify(project.y2ChatId)} }).then(p => p.local ? p.items.map(i => i.kind + (i.name ? ':' + i.name : '')) : null)`,
	);
	await shot(c, "3b-y2-answered");

	// ---- 4. the database holds nothing of it -----------------------------------------------------
	results.serverRowsForY2 = Number(
		(
			await sql(
				"select count(*)::int as n from agent_session where id::text = $1",
				[project.y2ChatId],
			)
		)[0]?.n ?? -1,
	);
	results.serverRowsForThread = Number(
		(
			await sql(
				"select count(*)::int as n from agent_session where id::text = $1",
				[THREAD],
			)
		)[0]?.n ?? -1,
	);
	results.serverFolderProjectsAfterY2 = await folderProjects();
	results.pageCallsAboutY2 = pageCalls.filter(
		(call) =>
			call.includes(project.y2ChatId) && !call.startsWith("GET /thread/"),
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
	results.projectKept =
		(results.projectsAfterRelaunch as string[]).length === 1;
	await delay(2000);
	results.y2RowAfterRelaunch = await waitFor(
		c,
		`document.querySelector('.sidebar-y2-row')`,
		20_000,
	);
	results.y2HistoryAfterRelaunch = await c.eval(
		`window.ytimesyDesktop.chats.page({ chatId: ${JSON.stringify(project?.y2ChatId ?? "none")} }).then(p => p.local ? p.items.length : -1)`,
	);
	await shot(c, "5-y2-after-relaunch");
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
		`window.ytimesyDesktop.chats.list().then(l => (l.chats||[]).some(x => x.id === ${JSON.stringify(THREAD)} && !x.projectId))`,
	);

	// ---- 5. what the server was asked ----------------------------------------------------------
	results.recorderSaw = Object.fromEntries(seen);
	results.consoleLines = consoleLines.slice(0, 30);
	results.serverFolderProjectsEnd = await folderProjects();
	await app.quit();
} finally {
	clearTimeout(overall);
	for (const app of launched) app.kill();
	recorder.close();
	await model.stop();
	writeFileSync(join(shots, "report.json"), JSON.stringify(results, null, 2));
	console.log(JSON.stringify(results, null, 2));
	// Nothing of this run stays alive after its report.
	setTimeout(() => process.exit(0), 500).unref?.();
}
