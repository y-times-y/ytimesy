// How fast a browser reads a local-only user's computer through the relay, hop by hop, on the
// local replica (the real desktop app, hidden; the web Worker and the DeviceHub in wrangler dev;
// a throwaway database; a scripted model; never a real model or the owner's app):
//
//   node --import tsx scripts/ademark/stack.ts --out <dir> --hub --local-only --port 8873
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/remote-read-speed.ts --out <dir> [--port 19573] [--chats 300]
//
// The computer's store is seeded with `--chats` chats (2 to 10 turns each) and three long ones
// (300 turns, commands with output). Then, from a signed-in headless browser:
//   1. list      the computer's chat list (the Computers section's read), N times
//   2. page      the first page of a short chat, N times
//   3. long      the first page of a long chat, N times
//   4. sidebar   a fresh page load: time until the Computers section shows a chat, and every
//                request the page makes for it in the first 25 s (a second, warm load as well)
//   5. open      a click on a chat in the Computers section: time until its last answer shows,
//                and the requests for it
//   6. live      a turn running on the computer (six steps, 1.5 s apart): how long after each
//                step's item is made the browser holds it, and the reads made meanwhile
// Each read records the browser's own times (headers, whole body) and the hops' Server-Timing
// and the stream's end-line timing when the server sends them. Results: <out>/remote-read/report.json.
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import { chromium } from "playwright-core";
import {
	open,
	PLAIN_KEY,
	parseRecoveryKey,
} from "../../packages/desktop/src/local/store-chats/crypto";
import { storeDirectory } from "../../packages/desktop/src/local/store-chats/setup";
import { ChatStore } from "../../packages/desktop/src/local/store-chats/store";
import { Cdp, type Launched, launch, pageTarget } from "./lib";
import { startScriptedModel } from "./scripted-model";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "19573" },
		chats: { type: "string", default: "300" },
		runs: { type: "string", default: "10" },
		label: { type: "string", default: "run" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const port = Number(values.port);
const RUNS = Number(values.runs);
const CHATS = Number(values.chats);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	cookie: string;
	userId: string;
	databaseUrl: string;
};
const work = join(out, "remote-read");
const home = join(work, "home");
const repo = join(work, "code", "speed-app");
const profile = join(work, "profile");
const CHROME =
	process.env.ADEMARK_CHROME ??
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"], textarea[placeholder^="Message"], textarea')`;
const results: Record<string, unknown> = { label: values.label };
const log = (step: string) =>
	console.error(`[speed] ${new Date().toISOString().slice(11, 19)} ${step}`);
const launched: Launched[] = [];
let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
const finish = (code: number) => {
	for (const app of launched) app.kill();
	void browser?.close().catch(() => undefined);
	writeFileSync(
		join(work, `report-${values.label}.json`),
		JSON.stringify(results, null, 2),
		"utf8",
	);
	console.log(JSON.stringify(results, null, 1));
	setTimeout(() => process.exit(code), 500).unref();
};
setTimeout(() => {
	results.timedOut = true;
	finish(2);
}, 900_000).unref();
for (const event of ["uncaughtException", "unhandledRejection"] as const)
	process.on(event, (error) => {
		console.error(`[speed] ${event}:`, error);
		results.failure = String(error).slice(0, 300);
		finish(1);
	});

const gitEnv = {
	...process.env,
	HOME: home,
	GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
	GIT_AUTHOR_NAME: "Speed",
	GIT_AUTHOR_EMAIL: "speed@example.com",
	GIT_COMMITTER_NAME: "Speed",
	GIT_COMMITTER_EMAIL: "speed@example.com",
};
rmSync(work, { recursive: true, force: true });
for (const dir of [repo, home]) mkdirSync(dir, { recursive: true });
writeFileSync(join(home, ".gitconfig"), "");
const git = (...args: string[]) =>
	execFileSync("git", args, { cwd: repo, env: gitEnv, encoding: "utf8" });
git("init", "--quiet", "-b", "main");
writeFileSync(join(repo, "README.md"), "# speed app\n");
git("add", ".");
git("commit", "--quiet", "-m", "first");

/** When each live step's reply left the model (the item is made right after). */
const liveSteps: { step: number; repliedAt: number }[] = [];
const LIVE_STEPS = 6;
const model = await startScriptedModel({
	decide: ({ allUserText, toolsSince }) => {
		if (!allUserText?.includes("LIVERUN")) return undefined;
		const done = toolsSince ?? 0;
		if (done >= LIVE_STEPS) return { text: "LIVEDONE all steps", delayMs: 0 };
		const step = done + 1;
		liveSteps.push({ step, repliedAt: Date.now() + 1500 });
		return {
			tool: {
				name: "bash",
				input: { command: `echo LIVEMARK-${step}` },
			},
			delayMs: 1500,
		};
	},
});

async function waitFor(c: Cdp, expression: string, timeoutMs = 30_000) {
	const end = Date.now() + timeoutMs;
	for (;;) {
		try {
			if (await c.eval<boolean>(`Boolean(${expression})`, false)) return true;
		} catch {}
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
	const shown = `document.body.innerText.includes(${JSON.stringify(message)})`;
	for (let attempt = 0; attempt < 8; attempt++) {
		try {
			await waitFor(c, COMPOSER, 15_000);
			await c.eval(`${COMPOSER}?.focus()`, false);
			await c.eval(`${COMPOSER}?.select()`, false);
			await c.send("Input.insertText", { text: message });
			await delay(300);
			await press(c, { key: "Enter", code: "Enter", vk: 13 });
			if (await waitFor(c, shown, 3000)) return true;
		} catch {
			await delay(500);
		}
	}
	return false;
}
async function attach() {
	const target = await pageTarget(port, 90_000, (u) =>
		u.startsWith(stack.origin),
	);
	return Cdp.connect(target.webSocketDebuggerUrl);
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
			YTIMESY_DEV_AUTO_RECOVERY_FILE: join(work, "recovery.txt"),
			YTIMESY_DEV_AUTO_CONFIRM: "1",
			YTIMESY_DEV_HIDE_WINDOW: "1",
		},
	});
	launched.push(app);
	return app;
};

// ---- the seeded store ------------------------------------------------------------------------
const OUTPUT = `${"src/server/handlers/config.ts:12  const raw = readFileSync(path, 'utf8')\n".repeat(30)}`;
function turnItems(chat: number, turn: number, commands: number) {
	const tag = `c${chat}t${turn}`;
	const items: Record<string, unknown>[] = [
		{
			kind: "userMessage",
			id: `${tag}-u`,
			text: `Turn ${turn} of chat ${chat}: the config is read on every request. Can you fix that and run the tests?`,
		},
	];
	for (let k = 0; k < commands; k++)
		items.push({
			kind: "commandExecution",
			id: `${tag}-cmd${k}`,
			command: `rg -n "readFileSync" src/server --glob '*.ts' # ${k}`,
			cwd: repo,
			status: "completed",
			output: OUTPUT,
			exitCode: 0,
		});
	items.push({
		kind: "agentMessage",
		id: `${tag}-a`,
		text: `SPEEDANSWER ${chat}/${turn}: the config is now read once at start.\n\n\`\`\`ts\nexport const config = load();\n\`\`\`\n\nThe tests pass.`,
		phase: "final_answer",
	});
	return items;
}
function encryptedKey(directory: string) {
	const recoveryText = readFileSync(join(work, "recovery.txt"), "utf8");
	const found =
		/YTY1(?:-[A-Za-z2-7]{1,4})+/.exec(recoveryText)?.[0] ?? recoveryText;
	const keys = JSON.parse(
		readFileSync(join(directory, "keys.json"), "utf8"),
	) as { recoveryWrap: string };
	return open(
		parseRecoveryKey(found),
		Buffer.from(keys.recoveryWrap, "base64"),
		"recovery-wrap",
	);
}
function seedStore(account: string) {
	const directory = storeDirectory(profile, account);
	// A new store is plain (no key) unless the app was told to encrypt it.
	const dataKey = existsSync(join(directory, "plain-store.txt"))
		? PLAIN_KEY
		: encryptedKey(directory);
	const store = ChatStore.open(directory, dataKey);
	const ids: { short: string[]; long: string[] } = { short: [], long: [] };
	const projectId = store.addLocalProject(repo).id;
	const total = CHATS + 3;
	for (let n = 0; n < total; n++) {
		// The newest chats are listed first: the long ones and the opened one are among them.
		const long = n >= total - 3;
		const turns = long ? 300 : 2 + (n % 9);
		const chatId = crypto.randomUUID();
		const items = Array.from({ length: turns }, (_, t) =>
			turnItems(n, t, long ? 3 : 1),
		).flat();
		const first = items[0] as { id: string; text: string };
		store.receiveTurn({
			chatId,
			turnId: `seed-${n}`,
			epoch: "seed",
			fromId: first.id,
			items: [first] as never,
			messages: [{ role: "user", content: first.text }],
			messagesFrom: 0,
		});
		store.finalizeTurn({
			chatId,
			turnId: `seed-${n}`,
			state: "completed",
			fromId: first.id,
			items: items as never,
		});
		// As the app keeps a chat it made: its folder and that folder's project.
		store.setChatMeta(chatId, { folder: repo, projectId } as never);
		(long ? ids.long : ids.short).push(chatId);
	}
	store.close();
	return ids;
}

const db = new pg.Client({ connectionString: stack.databaseUrl });
await db.connect();

type Timed = {
	headersMs: number;
	totalMs: number;
	bytes: number;
	status: number;
	serverTiming: string | null;
	endLine: string | null;
};
const median = (xs: number[]) => {
	const s = [...xs].sort((a, b) => a - b);
	return s.length ? (s[Math.floor((s.length - 1) / 2)] as number) : null;
};
/** Server-Timing entries ("name;dur=12") and the end line's timing, as medians by name. */
function hopMedians(runs: Timed[]) {
	const byName = new Map<string, number[]>();
	for (const run of runs) {
		for (const part of (run.serverTiming ?? "").split(",")) {
			const [name, ...rest] = part.trim().split(";");
			const dur = rest.find((p) => p.startsWith("dur="));
			if (name && dur)
				byName.set(name, [...(byName.get(name) ?? []), Number(dur.slice(4))]);
		}
		if (run.endLine) {
			try {
				const ms = (JSON.parse(run.endLine) as { ms?: Record<string, number> })
					.ms;
				for (const [name, value] of Object.entries(ms ?? {}))
					if (typeof value === "number")
						byName.set(`stream-${name}`, [
							...(byName.get(`stream-${name}`) ?? []),
							value,
						]);
			} catch {}
		}
	}
	return Object.fromEntries(
		[...byName].map(([name, xs]) => [name, median(xs)]),
	);
}
function summary(runs: Timed[]) {
	return {
		runs: runs.length,
		statuses: [...new Set(runs.map((r) => r.status))],
		headersMs: median(runs.map((r) => r.headersMs)),
		totalMs: median(runs.map((r) => r.totalMs)),
		maxTotalMs: Math.max(...runs.map((r) => r.totalMs)),
		bytes: median(runs.map((r) => r.bytes)),
		hops: hopMedians(runs),
	};
}

try {
	// ---- pair, then seed the store while the app is closed ----------------------------------
	{
		const app = start();
		const c = await attach();
		await c.send("Network.enable");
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
			`window.ytimesyDesktop.local.setModelKey('anthropic','sk-ant-speed-key')`,
		);
		for (let i = 0; i < 120; i++) {
			const open = await c
				.eval<boolean>(
					`window.ytimesyDesktop.chats.list().then(r => r.available)`,
				)
				.catch(() => false);
			if (open) break;
			await delay(500);
		}
		await delay(1500);
		c.close();
		await app.quit();
		const file = join(profile, "local-chats.json");
		const saved = JSON.parse(readFileSync(file, "utf8"));
		saved.folders = [repo];
		writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
	}
	log("paired");
	const seededAt = Date.now();
	const seeded = seedStore(stack.userId);
	results.seed = {
		chats: seeded.short.length + seeded.long.length,
		long: seeded.long.length,
		ms: Date.now() - seededAt,
	};

	// ---- the app again, and one chat made in its own window (the live run's chat) -----------
	const app = start();
	const c = await attach();
	await waitFor(c, COMPOSER, 60_000);
	await delay(2500);
	await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
	await chooseLocal(c);
	const FIRST = "SPEEDLIVE the chat a turn runs in";
	results.liveChatMade = await sendText(c, FIRST);
	await waitFor(c, `location.pathname.includes('/thread/')`, 20_000);
	const liveChatId =
		(await c.eval<string>("location.href", false))
			.split("/thread/")[1]
			?.split(/[?#]/)[0] ?? "";
	await waitFor(c, `document.body.innerText.includes('Echo:')`, 40_000);
	const deviceId = String(
		(
			await db.query(
				"select id from local_device where revoked_at is null order by last_seen_at desc nulls last limit 1",
			)
		).rows[0]?.id ?? "",
	);
	results.deviceId = deviceId ? "found" : "missing";

	log("app chat made");
	// ---- the browser -------------------------------------------------------------------------
	browser = await chromium.launch({ executablePath: CHROME, headless: true });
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
	await page.goto(stack.origin, { waitUntil: "domcontentloaded" });
	await delay(2000);

	// One timed read from the page itself (same cookie and origin as the app's own calls).
	const timed = (path: string, body: unknown): Promise<Timed> =>
		page.evaluate(
			async ({ path, body }) => {
				const started = performance.now();
				const response = await fetch(path, {
					signal: AbortSignal.timeout(20_000),
					method: "POST",
					credentials: "same-origin",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body),
				});
				const headersMs = performance.now() - started;
				const text = await response.text().catch(() => "timeout");
				const lines = text.trim().split("\n");
				return {
					headersMs,
					totalMs: performance.now() - started,
					bytes: text.length,
					status: response.status,
					serverTiming: response.headers.get("server-timing"),
					endLine: lines.at(-1) ?? null,
				};
			},
			{ path, body },
		);
	const scenario = async (name: string, path: string, body: unknown) => {
		// The first read by this browser is approved by the computer (auto-confirmed here): not timed.
		await timed(path, body).catch(() => undefined);
		const runs: Timed[] = [];
		for (let i = 0; i < RUNS; i++) {
			runs.push(
				await timed(path, body).catch(() => ({
					headersMs: 20_000,
					totalMs: 20_000,
					bytes: 0,
					status: 0,
					serverTiming: null,
					endLine: null,
				})),
			);
			await delay(150);
		}
		results[name] = summary(runs);
	};
	log("reads");
	await scenario("list", "/api/local-live/computer", {
		deviceId,
		op: "list",
		args: { limit: 50 },
	});
	await scenario("page", "/api/local-live/read", {
		sessionId: seeded.short.at(-2),
		deviceId,
		op: "page",
		args: {},
	});
	await scenario("long", "/api/local-live/read", {
		sessionId: seeded.long[0],
		deviceId,
		op: "page",
		args: {},
	});
	await page.close();

	// ---- the sidebar and opening a chat: what the page asks for ------------------------------
	const countRequests = (p: import("playwright-core").Page) => {
		const seen: { at: number; what: string }[] = [];
		p.on("request", (request) => {
			const u = new URL(request.url());
			if (u.origin !== new URL(stack.origin).origin) return;
			if (
				u.pathname.includes("/assets/") ||
				!["fetch", "xhr", "eventsource"].includes(request.resourceType())
			)
				return;
			// A server function is named by its path's last part.
			let what = `${request.method()} ${u.pathname.startsWith("/_serverFn/") ? "server-fn" : u.pathname}`;
			try {
				const body = JSON.parse(request.postData() ?? "{}") as {
					op?: string;
				};
				if (body.op) what = `${request.method()} ${u.pathname} ${body.op}`;
			} catch {}
			seen.push({ at: Date.now(), what });
		});
		return seen;
	};
	const tally = (seen: { what: string }[]) => {
		const out: Record<string, number> = {};
		for (const { what } of seen) out[what] = (out[what] ?? 0) + 1;
		return out;
	};
	const sidebarTitle = "Turn 0 of chat";
	const loadOnce = async (name: string) => {
		const p = await context.newPage();
		const seen = countRequests(p);
		const started = Date.now();
		await p.goto(stack.origin, { waitUntil: "domcontentloaded" });
		const domAt = Date.now();
		await p
			.getByRole("button", { name: "Reject all" })
			.click({ timeout: 1500 })
			.catch(() => undefined);
		const openLeft = p.getByRole("button", { name: "Open left sidebar" });
		if (await openLeft.count())
			await openLeft
				.first()
				.click()
				.catch(() => undefined);
		await p
			.locator(".sidebar-computers .sidebar-chat", { hasText: sidebarTitle })
			.first()
			.waitFor({ timeout: 60_000 })
			.catch(() => undefined);
		const listedAt = Date.now();
		await delay(Math.max(0, 25_000 - (Date.now() - started)));
		results[name] = {
			domContentLoadedMs: domAt - started,
			computersListShownMs: listedAt - started,
			requestsIn25s: tally(seen),
		};
		return p;
	};
	log("sidebar");
	(await loadOnce("sidebarCold")).close();
	const p = await loadOnce("sidebarWarm");
	const pageErrors: string[] = [];
	p.on("console", (message) => {
		if (message.type() === "error")
			pageErrors.push(message.text().slice(0, 300));
	});
	p.on("pageerror", (error) => pageErrors.push(String(error).slice(0, 300)));
	p.on("request", (request) => {
		if (request.url().includes("/api/client-error"))
			pageErrors.push(
				`client-error ${(request.postData() ?? "").slice(0, 400)}`,
			);
	});
	results.pageErrors = pageErrors;
	{
		const seen = countRequests(p);
		/** Clicks a Computers row and waits (at most a minute, even when the page hangs) for `needle`. */
		const openRow = async (title: string, needle: string) => {
			const clickedAt = Date.now();
			const shown = (async () => {
				await p
					.locator(".sidebar-computers .sidebar-chat", { hasText: title })
					.first()
					.evaluate((row) => (row as HTMLElement).click());
				await p.waitForFunction(
					(text) => document.body.innerText.includes(text),
					needle,
					{ timeout: 60_000, polling: 25 },
				);
				return true;
			})().catch(() => false);
			const ok = await Promise.race([shown, delay(62_000).then(() => false)]);
			return { clickToContentMs: Date.now() - clickedAt, shown: ok };
		};
		const opened = await openRow(
			`Turn 0 of chat ${CHATS - 2}:`,
			`SPEEDANSWER ${CHATS - 2}/`,
		);
		await delay(8000);
		await Promise.race([
			p
				.screenshot({ path: join(work, "open-chat.png") })
				.catch(() => undefined),
			delay(5000),
		]);
		results.openChat = { ...opened, requestsIn8s: tally(seen) };
		results.openLongChat = await openRow(
			`Turn 0 of chat ${CHATS + 2}:`,
			`SPEEDANSWER ${CHATS + 2}/299`,
		);
	}

	log("open");
	// ---- a turn running on the computer ------------------------------------------------------
	{
		const seen = countRequests(p);
		/** When the browser first held each step (a read's whole body arrived with it). */
		const heldAt = new Map<number, number>();
		p.on("response", async (response) => {
			if (!response.url().includes("/api/local-live/")) return;
			const text = await response.text().catch(() => "");
			const at = Date.now();
			for (const match of text.matchAll(/LIVEMARK-(\d)/g)) {
				const step = Number(match[1]);
				if (!heldAt.has(step)) heldAt.set(step, at);
			}
		});
		await p
			.locator(".sidebar-computers .sidebar-chat", { hasText: "SPEEDLIVE" })
			.first()
			.click({ timeout: 30_000 })
			.catch(() => undefined);
		await p
			.waitForFunction(
				() => document.body.innerText.includes("Echo:"),
				undefined,
				{ timeout: 60_000 },
			)
			.catch(() => undefined);
		const composer = p
			.locator('textarea[placeholder^="Follow up"], textarea')
			.first();
		await composer.click();
		await composer.fill("LIVERUN six steps");
		const sentAt = Date.now();
		seen.length = 0;
		await composer.press("Enter");
		await p
			.waitForFunction(
				() => document.body.innerText.includes("LIVEDONE"),
				undefined,
				{ timeout: 90_000, polling: 50 },
			)
			.catch(() => undefined);
		const doneAt = Date.now();
		await delay(1000);
		const lags = liveSteps
			.map(({ step, repliedAt }) =>
				heldAt.has(step) ? (heldAt.get(step) as number) - repliedAt : null,
			)
			.filter((x): x is number => x !== null);
		results.live = {
			liveChat: liveChatId ? "made" : "missing",
			steps: liveSteps.length,
			stepLagMs: lags,
			medianStepLagMs: median(lags),
			sendToDoneMs: doneAt - sentAt,
			requestsDuringTurn: tally(seen),
		};
	}
	log("live");
	await app.quit().catch(() => undefined);
	finish(0);
} catch (error) {
	results.failure = String(error).slice(0, 400);
	finish(1);
}
