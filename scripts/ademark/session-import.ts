// Real-Electron proof of "Continue a session" (hidden app, fixture HOME of fake
// agent sessions, scripted model, throwaway profile and database):
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/session-import.ts --out <dir> [--port 48960]
//
// Needs stack.ts and `measure.ts --tests setup` in the same --out. For every
// fixture agent: the list shows it, one session is chosen, a follow-up is sent,
// and the script checks the chat holds the imported thread, the model request
// carries the imported history, the new worktree carries the folder's
// uncommitted work, and no table of the server's database holds the history.
// Page screenshots only (CDP Page.captureScreenshot); never the screen.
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
import { createAgentFixtureHome } from "../../src/local-sessions/test-fixture-home";
import { Cdp, copyProfile, launch, pageTarget } from "./lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "48960" },
		agents: { type: "string" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	modelUrl: string;
	databaseUrl: string;
	requestLog: string;
};
const shots = join(out, "shots");
mkdirSync(shots, { recursive: true });
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"]')`;
const ANSWER = "Hello there, friend.";
const AGENTS = (
	values.agents ?? "claude,codex,opencode,pi,grok,gemini,cursor"
).split(",");
// The first user message of each fixture session.
const FIRST: Record<string, string> = {
	claude: "fix the parser please",
	codex: "install and test",
	opencode: "run the tests",
	pi: "first ask",
	grok: "run the build",
	gemini: "Fix the failing test in src/app.ts",
	cursor: "Make the build pass",
};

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
const press = async (
	c: Cdp,
	o: { key: string; code: string; vk: number; modifiers?: number },
) => {
	for (const type of ["rawKeyDown", "keyUp"])
		await c.send("Input.dispatchKeyEvent", {
			type,
			key: o.key,
			code: o.code,
			windowsVirtualKeyCode: o.vk,
			modifiers: o.modifiers ?? 0,
		});
};
async function shot(c: Cdp, name: string) {
	const { data } = await c.send("Page.captureScreenshot", { format: "png" });
	writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
}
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

// ---- the fixture: a real git repository with uncommitted work, and sessions for every agent
const fixture = createAgentFixtureHome();
const repo = fixture.repo;
rmSync(join(repo, ".git"), { recursive: true, force: true });
const git = (...args: string[]) =>
	execFileSync("git", args, {
		cwd: repo,
		stdio: "ignore",
		env: {
			...process.env,
			GIT_AUTHOR_NAME: "A",
			GIT_AUTHOR_EMAIL: "a@b.c",
			GIT_COMMITTER_NAME: "A",
			GIT_COMMITTER_EMAIL: "a@b.c",
		},
	});
git("init", "--quiet", "-b", "main");
writeFileSync(join(repo, "parser.txt"), "one\ntwo\n");
git("add", ".");
git("commit", "--quiet", "-m", "first");
writeFileSync(join(repo, "parser.txt"), "one\nTWO-EDITED-IN-SESSION\n");
writeFileSync(join(repo, "scratch-untracked.txt"), "UNTRACKED-WORK\n");

const profile = join(out, "profile-import");
copyProfile(join(out, "profile-base"), profile);
const file = join(profile, "local-chats.json");
const saved = JSON.parse(readFileSync(file, "utf8"));
saved.folders = [...new Set([...(saved.folders ?? []), repo])];
writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });

const port = Number(values.port);
const results: Record<string, unknown> = {};
const app = launch({
	profile,
	origin: stack.origin,
	port,
	home: join(out, "home"),
	modelUrl: stack.modelUrl,
	extraEnv: {
		YTIMESY_LOCAL_FIRST: "*",
		YTIMESY_DEV_AUTO_RECOVERY_FILE: join(out, "recovery.txt"),
		YTIMESY_DEV_AUTO_CONFIRM: "1",
		YTIMESY_DEV_HIDE_WINDOW: "1",
		YTIMESY_AGENT_SESSIONS_HOME: fixture.home,
	},
});
const db = new pg.Client({ connectionString: stack.databaseUrl });
try {
	const target = await pageTarget(port, 90_000);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Network.enable");
	await c.send("Runtime.enable");
	await c.send("Page.enable");
	const consoleLines: string[] = [];
	c.on("Runtime.consoleAPICalled", (p) => {
		const line = (p.args ?? [])
			.map((a: { value?: unknown; description?: string }) =>
				String(a.value ?? a.description),
			)
			.join(" ");
		if (/local-send|declined|refused|error/i.test(line))
			consoleLines.push(`${p.type} ${line.slice(0, 240)}`);
	});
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
	await db.connect();

	// The list through the bridge: every fixture agent.
	const started = Date.now();
	const list = await c.eval<{
		sessions: { agent: string; title: string | null; messages: number }[];
		problems: unknown[];
	}>(`window.ytimesyDesktop.local.agentSessions.list()`);
	results.listMs = Date.now() - started;
	results.listAgents = [...new Set(list.sessions.map((s) => s.agent))].sort();
	results.listProblems = list.problems;

	const reqLines = () =>
		readFileSync(stack.requestLog, "utf8").split("\n").filter(Boolean);
	const perAgent: Record<string, unknown> = {};
	for (const agent of AGENTS) {
		const row: Record<string, unknown> = {};
		perAgent[agent] = row;
		await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
		await waitFor(c, `document.querySelector('[data-kind=where-it-runs]')`);
		await chooseLocal(c);
		// Continue a session: the folder menu's entry.
		await c.eval(
			`document.querySelector('[data-kind=local-folder] button').click()`,
			false,
		);
		await waitFor(
			c,
			`[...document.querySelectorAll('[role=option], .project-picker-new')].some(e => e.textContent.includes('Continue a session'))`,
		);
		await clickText(c, ".project-picker-new", "Continue a session");
		row.dialog = await waitFor(
			c,
			`document.querySelector('.agent-sessions-row')`,
			30_000,
		);
		await delay(300);
		if (agent === AGENTS[0]) await shot(c, "01-dialog");
		row.dialogAgents = await c.eval<string[]>(
			`[...new Set([...document.querySelectorAll('.agent-sessions-row')].map(e => e.dataset.agent))]`,
			false,
		);
		row.quietLines = await c.eval<string[]>(
			`[...document.querySelectorAll('.agent-sessions-quiet li')].map(e => e.textContent)`,
			false,
		);
		const clicked = await c.eval<boolean>(
			`(() => { const el = document.querySelector('.agent-sessions-row[data-agent="${agent}"]'); if (!el) return false; el.click(); return true; })()`,
			false,
		);
		row.clicked = clicked;
		row.chip = await waitFor(
			c,
			`document.querySelector('.continuing-chip')`,
			30_000,
		);
		row.chipText = await c
			.eval<string>(
				`document.querySelector('.continuing-chip')?.textContent`,
				false,
			)
			.catch(() => null);
		// The imported thread is on screen before any message is sent.
		row.threadBeforeSend = await waitFor(
			c,
			`document.body.innerText.includes(${JSON.stringify(FIRST[agent])}) && document.body.innerText.includes('Imported from')`,
			10_000,
		);
		await shot(c, `02-before-send-${agent}`);
		// The follow-up.
		const text = `Please continue ${agent}`;
		await c.eval(`${COMPOSER}.focus()`, false);
		await c.send("Input.insertText", { text });
		const before = reqLines().length;
		for (let i = 0; i < 3; i++) {
			await delay(400);
			await press(c, { key: "Enter", code: "Enter", vk: 13 });
			if (
				await waitFor(
					c,
					`!document.querySelector('textarea[placeholder^="What would you like"]')`,
					6000,
				)
			)
				break;
		}
		row.answerShown = await waitFor(
			c,
			`document.body.innerText.includes(${JSON.stringify(ANSWER)})`,
			60_000,
		);
		await delay(2500);
		const url = await c.eval<string>("location.href", false);
		const chatId = url.split("/thread/")[1]?.split(/[?#]/)[0] ?? "";
		row.chatId = chatId;
		row.threadShowsImported = await c.eval<boolean>(
			`document.body.innerText.includes(${JSON.stringify(FIRST[agent])}) && document.body.innerText.includes('Imported from')`,
			false,
		);
		await shot(c, `03-thread-${agent}`);
		// The local store holds the imported thread and the follow-up.
		const held = await c
			.eval<string>(
				`window.ytimesyDesktop.chats.page({ chatId: ${JSON.stringify(chatId)}, turns: 100 }).then(p => JSON.stringify(p.items || []))`,
			)
			.catch(() => "");
		row.storeHoldsImported = held.includes(FIRST[agent] as string);
		row.storeHoldsFollowUp = held.includes(text);
		row.importHeader = held.includes("Imported from");
		// The model request carried the imported history.
		const requests = reqLines()
			.slice(before)
			.filter((l) => l.includes(text));
		const last = requests.at(-1) ?? "";
		row.modelRequestHasHistory = last.includes(FIRST[agent] as string);
		row.modelRequestHasFollowUp = last.includes(text);
		// The worktree carried the uncommitted work.
		const tree = join(
			resolve(repo, ".."),
			".ytimesy-worktrees",
			`${repo.split("/").at(-1)}-${chatId.slice(0, 8)}`,
		);
		row.worktree = existsSync(tree);
		row.carriedUntracked = existsSync(join(tree, "scratch-untracked.txt"));
		row.carriedEdit =
			existsSync(join(tree, "parser.txt")) &&
			readFileSync(join(tree, "parser.txt"), "utf8").includes(
				"TWO-EDITED-IN-SESSION",
			);
		// The server holds none of the imported history (every table).
		const tables = (
			await db.query<{ table_name: string }>(
				"select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE'",
			)
		).rows.map((r) => r.table_name);
		const leaks: string[] = [];
		for (const table of tables) {
			const { rows } = await db
				.query<{ t: string }>(`select t::text as t from "${table}" t`)
				.catch(() => ({ rows: [] as { t: string }[] }));
			if (rows.some((r) => r.t.includes(FIRST[agent] as string)))
				leaks.push(table);
		}
		row.serverTablesWithHistory = leaks;
		await delay(1500);
	}
	results.perAgent = perAgent;
	// The original folder was only read.
	results.originalUnchanged =
		readFileSync(join(repo, "parser.txt"), "utf8").includes(
			"TWO-EDITED-IN-SESSION",
		) && existsSync(join(repo, "scratch-untracked.txt"));
	results.console = consoleLines.slice(0, 20);
	writeFileSync(
		join(out, "session-import.json"),
		JSON.stringify(results, null, 2),
	);
	console.log(JSON.stringify(results, null, 2));
	c.close();
} finally {
	await db.end().catch(() => undefined);
	await app.quit();
	fixture.cleanup();
}
