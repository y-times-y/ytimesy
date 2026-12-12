// The Super agent (Y2) of a project of this computer, as the installed app runs it against
// production (local-only mode on, the edge reachable, the hub bound), in the hidden development
// app (throwaway profile, HOME, ports and database; never your real data):
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/super-agent-proof.ts --out <dir> [--port 19497]
//
// Needs `stack.ts --local-only --hub` running in the same --out. A scripted model answers.
//   1. "Open a folder on this computer" (the add-project page): a Super agent row for the
//      folder's project shows in the sidebar;
//   2. the new-chat composer on This computer, its "Choose a project" chip > "Add project
//      folder…" (the way a project is added while writing): two threads in that folder, one
//      finished, one kept running (the scripted model holds it); the folder's project, with its
//      Super agent row, exists;
//   3. that Super agent row is clicked and asked from its composer (the scripted model calls its
//      `threads` tool): the tool result names both threads and marks the held one working.
// Page screenshots only (CDP). Every step is bounded; the whole run ends in 9 minutes.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { Cdp, type Launched, launch, pageTarget } from "./lib";
import { type Decision, startScriptedModel } from "./scripted-model";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "19497" },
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
const work = join(out, "super-agent");
const home = join(work, "home");
const shop = join(work, "code", "shop-app");
const blog = join(work, "code", "blog-app");
const profile = join(work, "profile");
const shots = join(work, "shots");
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"], textarea[placeholder^="Message"], textarea')`;
const results: Record<string, unknown> = {};
const consoleLines: string[] = [];
const launched: Launched[] = [];

const overall = setTimeout(() => {
	console.error("[proof] overall timeout (9 minutes)");
	results.timedOut = true;
	console.log(JSON.stringify(results, null, 1));
	for (const app of launched) app.kill();
	process.exit(2);
}, 540_000);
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
for (const dir of [shop, blog, home, shots])
	mkdirSync(dir, { recursive: true });
writeFileSync(join(home, ".gitconfig"), "");
for (const repo of [shop, blog]) {
	git(repo, "init", "--quiet", "-b", "main");
	writeFileSync(join(repo, "README.md"), "# app\n");
	git(repo, "add", ".");
	git(repo, "commit", "--quiet", "-m", "first");
}

let threadsCalls = 0;
const toolResults: string[] = [];
let releaseHold: () => void = () => undefined;
const held = new Promise<void>((resolve) => {
	releaseHold = resolve;
});
const model = await startScriptedModel({
	decide: ({ text, sawToolResult, lastToolResult }): Decision => {
		if (/LISTTHREADS/.test(text)) {
			if (!sawToolResult && threadsCalls++ === 0)
				return { tool: { name: "threads", input: {} }, delayMs: 0 };
			if (lastToolResult) toolResults.push(lastToolResult);
			return {
				text: `Super agent saw: ${(lastToolResult ?? "").slice(0, 400)}`,
			};
		}
		if (/HOLDME/.test(text) && !sawToolResult)
			// The running thread: its first model call waits until the proof lets it go.
			return { text: "Done holding.", delayMs: 240_000 } as Decision;
		return undefined;
	},
	needles: ["THREADA done", "HOLDME"],
});
void held;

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
let addFolder = shop;
const start = () => {
	const app = launch({
		profile,
		origin: stack.origin,
		port,
		home,
		modelUrl: model.url,
		extraEnv: {
			YTIMESY_LOCAL_DEVICES: "*",
			YTIMESY_LOCAL_FIRST: "*",
			YTIMESY_LOCAL_ONLY: "*",
			// The Open a folder dialog is answered by this folder (dev hook, never in a packaged app).
			YTIMESY_DEV_ADD_FOLDER: addFolder,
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
const y2Row = (name: string) =>
	`[...document.querySelectorAll('.sidebar-y2-row')].find(r => r.textContent.includes(${JSON.stringify(name)}))`;
const sidebarY2 = (c: Cdp) =>
	c.eval<string[]>(
		`[...document.querySelectorAll('.sidebar-y2-row')].map(r => r.textContent.trim().slice(0, 80))`,
		false,
	);
const listed = (c: Cdp) =>
	c.eval<
		{
			id: string;
			title: string;
			projectId: string | null;
			role: string | null;
			state: string;
			folder: string | null;
		}[]
	>(
		`window.ytimesyDesktop.chats.list().then(l => (l.chats||[]).map(x => ({ id: x.id, title: x.title, projectId: x.projectId ?? null, role: x.role ?? null, state: x.state, folder: x.folder ?? null })))`,
	);

/** Clicks the option of an open menu whose text includes `label`. */
async function pickOption(c: Cdp, label: string) {
	await waitFor(
		c,
		`[...document.querySelectorAll('[role=option]')].some(e=>e.textContent.includes(${JSON.stringify(label)}))`,
		10_000,
	);
	return c.eval<boolean>(
		`(() => { const o = [...document.querySelectorAll('[role=option]')].find(e=>e.textContent.includes(${JSON.stringify(label)})); if (o) o.click(); return Boolean(o); })()`,
		false,
	);
}

/**
 * A new thread from the page's own new-chat composer, on this computer: the composer's
 * "Choose a project" chip takes the folder (`add`: its "Add project folder…" item, answered by
 * the dev folder hook; else the folder's own item), a local model, then the message.
 */
async function newThread(
	c: Cdp,
	text: string,
	folder: { add: boolean; name: string },
) {
	await c.eval(
		`document.querySelector('.sidebar-section-add')?.click()`,
		false,
	);
	await waitFor(c, COMPOSER, 20_000);
	await delay(800);
	const place = await c.eval<string>(
		`document.querySelector('[data-kind=where-it-runs] button')?.textContent ?? ''`,
		false,
	);
	if (!place.includes("This computer")) {
		await c.eval(
			`(() => { const b = document.querySelector('[data-kind=where-it-runs] button'); if (b) b.click(); })()`,
			false,
		);
		await pickOption(c, "This computer");
	}
	await waitFor(
		c,
		`document.querySelector('[aria-label="Project folder"]')`,
		15_000,
	);
	await c.eval(
		`document.querySelector('[aria-label="Project folder"]')?.click()`,
		false,
	);
	const picked = await pickOption(
		c,
		folder.add ? "Add project folder" : folder.name,
	);
	await waitFor(
		c,
		`document.querySelector('[aria-label="Project folder"]')?.textContent?.includes(${JSON.stringify(folder.name)})`,
		15_000,
	);
	await waitFor(c, `document.querySelector('#session-harness-select')`, 15_000);
	await c.eval(
		`document.querySelector('#session-harness-select')?.click()`,
		false,
	);
	if (
		await waitFor(
			c,
			`document.querySelector('[data-local-source] [data-model-option]')`,
			8_000,
		)
	)
		await c.eval(
			`document.querySelector('[data-local-source] [data-model-option]')?.click()`,
			false,
		);
	await delay(500);
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	const before = await c.eval<string>("location.pathname", false);
	const sent = await sendText(c, text);
	await waitFor(
		c,
		`location.pathname.includes('/thread/') && location.pathname !== ${JSON.stringify(before)}`,
		30_000,
	);
	const url = await c.eval<string>("location.href", false);
	return {
		picked,
		sent,
		chatId: url.split("/thread/")[1]?.split(/[?#]/)[0] ?? "",
	};
}

try {
	// ---- profile: pair with the stack, a model key (the edge stays the stack's, as production's is reachable)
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
	}

	// ---- 1. "Open a folder on this computer" (the add-project page): its Super agent row ---------
	addFolder = blog;
	let app = start();
	let c = await attach();
	await waitFor(c, COMPOSER, 60_000);
	results.storeOpen = await chatsOpen(c);
	results.gate = await c.eval(`window.ytimesyDesktop.chats.state()`);
	await delay(3000);
	results.y2RowsAtStart = await sidebarY2(c);
	await c.send("Page.navigate", { url: `${stack.origin}/?addProject=1` });
	results.openFolderShown = await waitFor(
		c,
		`document.querySelector('.open-folder')`,
		30_000,
	);
	await c.eval(`document.querySelector('.open-folder')?.click()`, false);
	results.openFolderProjects = await (async () => {
		for (let i = 0; i < 40; i++) {
			const list = await bridge<{ projects: { name: string; y2: boolean }[] }>(
				c,
				"projects()",
			);
			if (list.projects.length) return list.projects;
			await delay(500);
		}
		return [];
	})();
	results.bug2_openFolder_y2Row = await waitFor(c, y2Row("blog-app"), 20_000);
	results.y2RowsAfterOpenFolder = await sidebarY2(c);
	await shot(c, "1-open-folder");
	await app.quit();

	// ---- 2. the composer's "Choose a project" > "Add project folder…", two threads in it ---------
	addFolder = shop;
	app = start();
	c = await attach();
	await waitFor(c, COMPOSER, 60_000);
	await chatsOpen(c);
	await delay(2000);
	const a = await newThread(c, "THREADA done: say hi", {
		add: true,
		name: "shop-app",
	});
	results.threadA = a;
	results.threadAAnswered = await waitFor(
		c,
		`document.body.innerText.includes('Echo:')`,
		40_000,
	);
	results.threadAAt = Math.round(performance.now() / 1000);
	await shot(c, "2a-thread-a");
	const b = await newThread(c, "HOLDME keep working", {
		add: false,
		name: "shop-app",
	});
	results.threadB = b;
	results.threadBAt = Math.round(performance.now() / 1000);
	await shot(c, "2b-thread-b");
	results.threadBRunning = await (async () => {
		for (let i = 0; i < 60; i++) {
			const rows = await listed(c).catch(() => []);
			if (rows.find((r) => r.id === b.chatId)?.state === "running") return true;
			await delay(500);
		}
		return false;
	})();
	await delay(2000);
	results.storeProjects = await bridge(c, "projects()");
	results.listedThreads = (await listed(c)).filter(
		(row) => row.id === a.chatId || row.id === b.chatId || row.role === "y2",
	);
	results.bug2_composerAdd_y2Row = await waitFor(c, y2Row("shop-app"), 15_000);
	results.y2RowsAfterThreads = await sidebarY2(c);
	await shot(c, "2-threads");

	// ---- 3. the Super agent of the folder's project, asked from its own composer ---------------
	const shopProject = (
		(
			results.storeProjects as {
				projects?: { name: string; y2ChatId: string }[];
			}
		).projects ?? []
	).find((p) => p.name === "shop-app");
	if (await waitFor(c, y2Row("shop-app"), 1000)) {
		await c.eval(
			`(${y2Row("shop-app")})?.querySelector('.sidebar-chat')?.click()`,
			false,
		);
		await delay(2500);
		results.y2OpenedPath = await c.eval<string>("location.pathname", false);
		results.y2OpenedIsY2 = Boolean(
			shopProject &&
				String(results.y2OpenedPath).includes(shopProject.y2ChatId),
		);
		await shot(c, "3a-y2-open");
		results.y2Sent = await sendText(c, "LISTTHREADS what is going on here?");
		results.y2Answered = await waitFor(
			c,
			`document.body.innerText.includes('Super agent saw')`,
			60_000,
		);
		await shot(c, "3b-y2-answered");
	}
	results.threadsToolCalls = threadsCalls;
	results.toolResults = toolResults.map((r) => r.slice(0, 1500));
	const seen = toolResults.join("\n");
	results.bug1_toolNamesThreadA = seen.includes("THREADA");
	results.bug1_toolNamesThreadB = seen.includes("HOLDME");
	results.bug1_toolMarksWorking = /working|running/i.test(seen);
	results.modelRequests = model.requests.map((r) => ({
		lastUser: r.lastUser.slice(0, 60),
		answered: r.answered,
		sawToolResult: r.sawToolResult,
	}));
	releaseHold();
	results.consoleLines = consoleLines
		.filter((line) => !line.includes("#418"))
		.slice(0, 40);
	await app.quit();
} finally {
	clearTimeout(overall);
	for (const app of launched) app.kill();
	await model.stop();
	writeFileSync(join(shots, "report.json"), JSON.stringify(results, null, 2));
	console.log(JSON.stringify(results, null, 2));
	setTimeout(() => process.exit(0), 500).unref?.();
}
