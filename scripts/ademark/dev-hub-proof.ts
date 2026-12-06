// Proof that the development runner (scripts/desktop-dev.ts) pushes to the app
// like production: the in-process dev edge serves the DeviceHub, the web
// server's enqueue pushes to it, and a turn queued for the computer is claimed
// within milliseconds of the wake instead of waiting for a poll.
//
//   node --import tsx scripts/ademark/dev-hub-proof.ts [--port 48860] [--no-hub]
//
// Own ports (web, edge, CDP: port, port+1, port+2), a throwaway database in
// the local rehearsal Postgres (devhub_<port>, dropped at the end), a throwaway
// app profile, a hidden window, a fake `claude` CLI as the computer's model.
// Never touches 3000/3100/9333 (a developer's running dev app). Steps:
//   1. desktop-dev once to pair the app (signed in with a seeded cookie);
//   2. desktop-dev again; ask the computer's Y² to start a thread (hop 1: Y²'s
//      own turn, hop 2: the thread's turn queued by start_thread), then send a
//      follow-up to the thread from the web composer (hop 3);
//   3. wakeAt -> claimedAt of each, from the runner's own device-hops lines.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import { freshDatabase } from "../rehearsal/db";
import { applyRehearsalEnvironment } from "../rehearsal/env";
import { Cdp } from "./lib";

const { values } = parseArgs({
	options: {
		port: { type: "string", default: "48860" },
		"no-hub": { type: "boolean", default: false },
		// Debugging: stop after the Y² page is ready and keep the app up.
		hold: { type: "boolean", default: false },
	},
});
const root = resolve(import.meta.dirname, "../..");
const webPort = Number(values.port);
const edgePort = webPort + 1;
const cdpPort = webPort + 2;
for (const port of [3000, 3100, 9333])
	if ([webPort, edgePort, cdpPort].includes(port))
		throw new Error(`Refusing to use ${port}.`);
const origin = `http://127.0.0.1:${webPort}`;
const work = join(tmpdir(), `dev-hub-proof-${webPort}`);
const home = join(work, "home");
const profile = join(work, "profile");
const repo = join(work, "code", "app");
const bare = join(work, "remote.git");
const fakeClaude = join(work, "fake-claude.cjs");
const BRIEF = "Reply with just the name Het";
const Y2_ASK = "start a helper thread to give one name";
const DONE = "PROOF-STARTED";
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"], textarea[placeholder^="Message"], textarea')`;

rmSync(work, { recursive: true, force: true });
for (const dir of [home, profile, repo, bare])
	mkdirSync(dir, { recursive: true });
writeFileSync(join(home, ".gitconfig"), "");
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
git(bare, "init", "--quiet", "--bare", "-b", "main");
git(repo, "init", "--quiet", "-b", "main");
writeFileSync(join(repo, "README.md"), "# proof app\n");
git(repo, "add", ".");
git(repo, "commit", "--quiet", "-m", "first");
git(
	repo,
	"remote",
	"add",
	"origin",
	"https://github.com/y-times-y/ytimesy.git",
);
git(
	repo,
	"config",
	`url.${bare}.insteadOf`,
	"https://github.com/y-times-y/ytimesy.git",
);
git(repo, "push", "--quiet", "origin", "main");

// The computer's model: a stand-in for `claude`; Y²'s turn (it gets an MCP
// config) calls start_thread, a thread's turn just answers.
writeFileSync(
	fakeClaude,
	`#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('2.0.0 (fake)'); process.exit(0); }
const after = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : ''; };
const config = after('--mcp-config');
(async () => {
  let text = 'Het';
  if (config) {
    const server = JSON.parse(fs.readFileSync(config, 'utf8')).mcpServers.ytimesy;
    const call = (name, input) => fetch(server.url, { method: 'POST', headers: { 'content-type': 'application/json', ...server.headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: input } }) }).then(r => r.json());
    const first = await call('start_thread', { title: 'Name', brief: ${JSON.stringify(BRIEF)}, model: 'Claude Haiku 5.5', machine: 'small' });
    text = 'FIRST: ' + JSON.stringify(first.result ? first.result.content[0].text : first) + ' ${DONE}';
  }
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: '11111111-1111-4111-8111-111111111111' }));
})();
`,
	{ mode: 0o755 },
);

// ---- the throwaway database and a signed-in user ------------------------------
const databaseName = `devhub_${webPort}`;
const databaseUrl = await freshDatabase(root, databaseName);
applyRehearsalEnvironment(databaseUrl);
const { seedOwner, createRehearsalUser } = await import("../rehearsal/seed");
const { harnessVariantFromFlags } = await import(
	"../../src/domain/harness-variant"
);
const { database } = await import("../../src/server/adapters/database");
const { recordLegalAcceptance } = await import(
	"../../src/server/adapters/legal-acceptance"
);
const owner = await seedOwner();
const user = await createRehearsalUser(
	owner,
	"devhub",
	harnessVariantFromFlags(),
);
await recordLegalAcceptance(user.userId, "signup");
const token = randomBytes(24).toString("base64url");
await database().query(
	`insert into auth_session(id,"expiresAt",token,"updatedAt","userId") values($1,now()+interval '1 day',$2,now(),$3)`,
	[randomUUID(), token, user.userId],
);
const cookie = encodeURIComponent(
	`${token}.${createHmac("sha256", process.env.BETTER_AUTH_SECRET ?? "")
		.update(token)
		.digest("base64")}`,
);

// ---- desktop-dev, with the log kept ---------------------------------------------
const log: { at: number; line: string }[] = [];
let child: ChildProcess | undefined;
function startDev() {
	const env = {
		...process.env,
		HOME: home,
		YTIMESY_PRODUCTION_DATABASE_REF: "not-the-production-ref",
		YTIMESY_DEV_WEB_PORT: String(webPort),
		YTIMESY_DEV_EDGE_PORT: String(edgePort),
		YTIMESY_DEV_CDP: String(cdpPort),
		YTIMESY_DEV_USER_DATA: profile,
		YTIMESY_DEV_HIDE_WINDOW: "1",
		YTIMESY_DEV_AUTO_RECOVERY_FILE: join(work, "recovery.txt"),
		YTIMESY_DEV_AUTO_CONFIRM: "1",
		YTIMESY_CLAUDE_BIN: fakeClaude,
		FREESTYLE_API_KEY: "proof-unused",
		...(values["no-hub"] ? { YTIMESY_DEV_NO_HUB: "1" } : {}),
	};
	const next = spawn(
		process.execPath,
		["--import", "tsx", join(root, "scripts/desktop-dev.ts")],
		{ cwd: root, env, stdio: ["ignore", "pipe", "pipe"] },
	);
	const take = (chunk: Buffer) => {
		for (const line of String(chunk).split("\n"))
			if (line.trim()) log.push({ at: Date.now(), line });
	};
	next.stdout?.on("data", take);
	next.stderr?.on("data", take);
	child = next;
	return next;
}
async function stopDev() {
	if (!child) return;
	const closed = new Promise<void>((done) =>
		child?.once("close", () => done()),
	);
	child.kill("SIGTERM");
	await Promise.race([closed, delay(20_000)]);
	if (child.exitCode === null) child.kill("SIGKILL");
	child = undefined;
}
async function attach() {
	for (let i = 0; i < 240; i++) {
		try {
			const list = (await (
				await fetch(`http://127.0.0.1:${cdpPort}/json`)
			).json()) as { type: string; webSocketDebuggerUrl: string }[];
			const page = list.find((x) => x.type === "page");
			if (page) {
				const c = await Cdp.connect(page.webSocketDebuggerUrl);
				await c.send("Network.enable");
				await c.send("Runtime.enable");
				c.on("Runtime.consoleAPICalled", (e) => {
					if (e.type === "error" || e.type === "warning")
						pageErrors.push(
							`${e.type}: ${e.args
								.map(
									(a: { value?: unknown; description?: string }) =>
										a.value ?? a.description,
								)
								.join(" ")
								.slice(0, 300)}`,
						);
				});
				c.on("Runtime.exceptionThrown", (e) =>
					pageErrors.push(
						`exception: ${e.exceptionDetails?.text} ${e.exceptionDetails?.exception?.description?.slice(0, 300)}`,
					),
				);
				c.on("Network.responseReceived", (e) => {
					if (e.response.status >= 400)
						pageErrors.push(
							`http ${e.response.status} ${e.response.url.slice(0, 120)}`,
						);
				});
				return c;
			}
		} catch {
			// not up yet
		}
		await delay(500);
	}
	throw new Error("the app never opened a page");
}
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
/** The privacy card (and any card with a Continue button) that stands in front of the app. */
const CONTINUE = `(() => { const b=[...document.querySelectorAll('button')].find(e=>/^(Continue|Done|Keep local)$/.test(e.textContent.trim())); if (b) { b.click(); return true; } return false; })()`;
async function dismiss(c: Cdp) {
	for (let i = 0; i < 4; i++) {
		if (!(await c.eval<boolean>(CONTINUE, false).catch(() => false))) return;
		await delay(600);
	}
}
async function press(c: Cdp) {
	for (const type of ["rawKeyDown", "keyUp"])
		await c.send("Input.dispatchKeyEvent", {
			type,
			key: "Enter",
			code: "Enter",
			windowsVirtualKeyCode: 13,
		});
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
		await press(c);
		if (await waitFor(c, shown, 3000)) return;
		await c.eval(
			`(() => { const f = ${COMPOSER}.closest('form') ?? ${COMPOSER}.parentElement.parentElement; const b = [...f.querySelectorAll('button')].filter(x => !x.disabled).pop(); if (b) b.click(); })()`,
			false,
		);
		if (await waitFor(c, shown, 3000)) return;
	}
}
const hops = () =>
	log
		.map((entry) => {
			const at = entry.line.indexOf('{"ytimesy":"device-hops"');
			if (at < 0) return null;
			try {
				return JSON.parse(entry.line.slice(at)) as {
					turn: string;
					wakeAt: number;
					claimSentAt: number;
					claimedAt: number;
					runAt: number;
				};
			} catch {
				return null;
			}
		})
		.filter((hop): hop is NonNullable<typeof hop> => hop !== null);

let page: Cdp | undefined;
const pageErrors: string[] = [];
const results: Record<string, unknown> = { hub: !values["no-hub"] };
const db = new pg.Client({ connectionString: databaseUrl });
await db.connect();
try {
	// 1. pair the app.
	startDev();
	{
		const c = await attach();
		await c.send("Network.setCookie", {
			name: "better-auth.session_token",
			value: cookie,
			url: origin,
			httpOnly: true,
			expires: Math.floor(Date.now() / 1000) + 86400,
		});
		await c.send("Page.navigate", { url: origin });
		await waitFor(c, `document.body.innerText.includes('Continue')`, 90_000);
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
			await dismiss(c);
			if (st.paired) break;
			if (i > 120) throw new Error("the app never paired itself");
			await delay(500);
		}
		await delay(1500);
		c.close();
	}
	await stopDev();
	const file = join(profile, "local-chats.json");
	const saved = JSON.parse(readFileSync(file, "utf8"));
	saved.folders = [repo];
	writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
	log.length = 0;

	// 2. the run.
	startDev();
	const c = await attach();
	page = c;
	await waitFor(c, `document.querySelector('textarea')`, 90_000);
	await delay(3000);
	await c.send("Page.navigate", { url: origin });
	await waitFor(c, `document.querySelector('textarea')`, 90_000);
	await delay(3000);
	results.hubLines = log
		.map((entry) => entry.line)
		.filter((line) => /hub/i.test(line))
		.slice(0, 8);

	await dismiss(c);
	// The computer's Y2: ask it to start a thread (its turn is queued by the web
	// server and claimed by the app: a push when the hub is up).
	let y2: string | undefined;
	for (let i = 0; i < 60 && !y2; i++) {
		y2 = (
			await db.query(
				`select id::text from agent_session where chat_role='y2' and execution_place='device' limit 1`,
			)
		).rows[0]?.id;
		if (!y2) {
			await c.send("Page.navigate", { url: origin });
			await delay(2000);
		}
	}
	if (!y2) throw new Error("no computer Y2 was made");
	await c.send("Page.navigate", { url: `${origin}/thread/${y2}` });
	await waitFor(c, COMPOSER, 60_000);
	await delay(1500);
	await dismiss(c);
	// A local model for it (this computer's Claude Code).
	await c.eval(
		`document.querySelector('button[aria-label="Model"]')?.click()`,
		false,
	);
	await delay(800);
	results.modelOptions = await c.eval<string[]>(
		`[...document.querySelectorAll('[data-model-option]')].map(e => e.textContent.trim().slice(0, 40) + (e.closest('[data-local-source]') ? ' [local]' : ''))`,
		false,
	);
	await c.eval(
		`(document.querySelector('[data-local-source] [data-model-option]') ?? document.querySelector('[data-model-option]'))?.click()`,
		false,
	);
	await delay(500);
	if (values.hold) {
		console.log("HOLD");
		await delay(1_500_000);
	}
	const newChat = hops().length;
	await sendText(c, Y2_ASK);
	results.doneShown = await waitFor(
		c,
		`document.body.innerText.includes(${JSON.stringify(DONE)})`,
		90_000,
	);
	let thread: { id: string } | undefined;
	for (let i = 0; i < 120 && !thread; i++) {
		thread = (
			await db.query(
				`select id::text from agent_session where title='Name' and chat_role is null limit 1`,
			)
		).rows[0];
		if (!thread) await delay(500);
	}
	if (!thread) throw new Error("no thread was started");
	await c.send("Page.navigate", { url: `${origin}/thread/${thread.id}` });
	results.threadAnswered = await waitFor(
		c,
		`document.body.innerText.includes('Het')`,
		60_000,
	);
	await delay(2000);
	// A follow-up queued from the web composer in that thread.
	const followUp = hops().length;
	await sendText(c, "And one more name please");
	for (let i = 0; i < 120 && hops().length < followUp + 1; i++)
		await delay(250);
	await delay(1000);

	// More samples: three more rounds of Y² starting a thread, three more follow-ups.
	const rounds: number[] = [];
	for (let round = 0; round < 3; round++) {
		await c.send("Page.navigate", { url: `${origin}/thread/${y2}` });
		await waitFor(c, COMPOSER, 60_000);
		await delay(1500);
		const b = hops().length;
		rounds.push(b);
		await sendText(c, `${Y2_ASK} (${round + 2})`);
		for (let i = 0; i < 240 && hops().length < b + 2; i++) await delay(250);
		await delay(500);
	}
	const more: number[] = [];
	for (let round = 0; round < 3; round++) {
		await c.send("Page.navigate", { url: `${origin}/thread/${thread.id}` });
		await waitFor(c, COMPOSER, 60_000);
		await delay(1500);
		const b = hops().length;
		more.push(b);
		await sendText(c, `Another name please (${round + 2})`);
		for (let i = 0; i < 240 && hops().length < b + 1; i++) await delay(250);
		await delay(500);
	}
	const all = hops();
	const created = new Map<string, number>();
	for (const hop of all) {
		const row = (
			await db.query(
				`select (extract(epoch from created_at) * 1000)::float8 as ms from api_turn where id::text = $1`,
				[hop.turn],
			)
		).rows[0];
		if (row) created.set(hop.turn, row.ms);
	}
	const ms = (hop: (typeof all)[number]) => ({
		queuedToClaimed: Math.round(
			hop.claimedAt - (created.get(hop.turn) ?? Number.NaN),
		),
		wakeToClaimSent: hop.claimSentAt - hop.wakeAt,
		wakeToClaimed: hop.claimedAt - hop.wakeAt,
		wakeToRun: hop.runAt - hop.wakeAt,
	});
	results.y2Turn = all[newChat] ? ms(all[newChat]) : null;
	results.y2StartedThreadTurn = all[newChat + 1] ? ms(all[newChat + 1]) : null;
	results.followUpTurn = all[followUp] ? ms(all[followUp]) : null;
	results.allHops = all.map(ms);
	const queued = (indexes: number[]) =>
		indexes.map((i) => (all[i] ? ms(all[i]).queuedToClaimed : null));
	results.samples = {
		y2Turns: queued([newChat, ...rounds]),
		startedThreadTurns: queued([newChat + 1, ...rounds.map((b) => b + 1)]),
		webFollowUps: queued([followUp, ...more]),
	};
	results.logOnce = {
		hubLines: log
			.map((entry) => entry.line)
			.filter((line) => /hub|edge 4/i.test(line)),
	};
	c.close();
} catch (error) {
	results.error = String(error);
	results.tail = log
		.map((entry) => entry.line)
		.filter(
			(line) =>
				/^[a-z([{"]/i.test(line) && !/^(runtime stats|session\.|\})/.test(line),
		)
		.slice(-40);
	results.composer = await page
		?.eval<string>(
			`(() => { const t = ${COMPOSER}; return t ? t.outerHTML.slice(0, 300) + ' VALUE=' + t.value : 'none'; })()`,
			false,
		)
		.catch(() => null);
	await page
		?.send<{ data: string }>("Page.captureScreenshot", { format: "png" })
		.then(({ data }) =>
			writeFileSync(
				"/private/tmp/claude-501/-Users-hetpatel-Documents-ChatGPT-cloud/0ab61382-a7e1-409e-b9c6-41a02f917dcd/scratchpad/proof-fail.png",
				Buffer.from(data, "base64"),
			),
		)
		.catch(() => undefined);
	results.pageErrors = pageErrors.slice(-15);
	results.turns = (
		await db
			.query(
				`select session_id::text, state from api_turn order by created_at desc limit 5`,
			)
			.catch((e) => ({ rows: [String(e)] }))
	).rows;
	results.status = await page
		?.eval(`window.ytimesyDesktop.local.status()`)
		.catch(() => null);
	results.buttons = await page
		?.eval<string[]>(
			`[...document.querySelectorAll('button')].map(b => (b.getAttribute('aria-label') || b.textContent.trim()).slice(0,30) + (b.disabled ? ' [disabled]' : '')).slice(-8)`,
			false,
		)
		.catch(() => null);
	results.pageText = await page
		?.eval<string>("document.body.innerText", false)
		.then((text) => text.slice(-1200))
		.catch(() => null);
} finally {
	await stopDev().catch(() => undefined);
	await db.end().catch(() => undefined);
	await database()
		.end?.()
		.catch(() => undefined);
	const admin = new pg.Client({
		connectionString: databaseUrl.replace(/\/[^/]*$/, "/postgres"),
	});
	await admin.connect().catch(() => undefined);
	await admin
		.query(`drop database if exists ${databaseName} with (force)`)
		.catch(() => undefined);
	await admin.end().catch(() => undefined);
	if (existsSync(work)) rmSync(work, { recursive: true, force: true });
}
console.log(JSON.stringify(results, null, 2));
process.exit(0);
