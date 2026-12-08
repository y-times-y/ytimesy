// Real-Electron proof that a writer helper's work in a chat on this computer
// reaches the chat's own branch (hidden window, own ports, scripted model,
// CDP screenshots only):
//   1. the desktop app, paired, one git folder, a local model key;
//   2. a new chat on this computer: the scripted lead starts a writer (agent
//      tool), says so and ends its turn;
//   3. the writer (scripted) writes parser.txt in its own worktree and ends;
//      the runtime applies its patch to the chat's worktree, and the woken
//      lead answers;
//   4. the chat's own branch (ytimesy/local-<8>) holds parser.txt, its
//      worktree is clean, and the Diffs panel shows 1 file changed.
//
//   node --import tsx scripts/ademark/subagent-integration-proof.ts --out <dir> [--port 48771] [--delegate-refused]
//
// Needs stack.ts running in the same --out, and ADEMARK_APP / ADEMARK_APP_DIR
// for the unpackaged app. It kills only what it started.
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
import { Cdp, type Launched, launch, pageTarget } from "./lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "48771" },
		tag: { type: "string", default: "run" },
		// The prompt says not to delegate: the agent tools are not offered.
		// Turns project Y off in the stack's database (a builder lead).
		"no-y": { type: "boolean", default: false },
		"delegate-refused": { type: "boolean", default: false },
		"content-free-lead": { type: "boolean", default: false },
		identity: { type: "boolean", default: false },
		"local-first": { type: "boolean", default: false },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	cookie: string;
	modelUrl: string;
	databaseUrl: string;
};
const port = Number(values.port);
const work = join(out, `si-${values.tag}`);
const home = join(work, "home");
const repo = join(work, "code", "app");
const profile = join(work, "profile");
const shots = join(work, "shots");
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"], textarea[placeholder^="Message"], textarea')`;
// --content-free-lead: a plain task (no "do not delegate"): with --local-first the agent tools must be absent by themselves.
const plain = values["delegate-refused"] || values["content-free-lead"];
const LEAD = values["content-free-lead"]
	? "LEADTASK Add notes.txt."
	: values["delegate-refused"]
		? "LEADTASK Add notes.txt yourself. Do not delegate."
		: "LEADTASK Add parser.txt with the word parsed.";
const WRITER_BRIEF = "WRITERBRIEF create parser.txt containing the word parsed";
const DONE = "The parser is in: parser.txt.";

const results: Record<string, unknown> = {};
const db = new pg.Client({ connectionString: stack.databaseUrl });
await db.connect();
if (values["no-y"]) await db.query(`update project set y_enabled=false`);
await db.query(`delete from agent_session where agent_role='writer'`);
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
mkdirSync(home, { recursive: true });
mkdirSync(shots, { recursive: true });
writeFileSync(
	join(home, ".gitconfig"),
	// --identity: the computer's own version control has an identity (the commit is then by it, the bot is the committer).
	values.identity
		? "[user]\n\tname = E2E User\n\temail = e2e-user@example.com\n"
		: "",
);
git(repo, "init", "--quiet", "-b", "main");
writeFileSync(join(repo, "README.md"), "# proof app\n");
git(repo, "add", ".");
git(repo, "commit", "--quiet", "-m", "first");

writeFileSync(
	join(out, "model-script.json"),
	JSON.stringify({
		// The woken lead: a writer's report whose work was applied.
		"were applied to your checkout": [{ text: DONE }],
		[WRITER_BRIEF]: [
			{
				tool: "bash",
				input: { command: "echo parsed > parser.txt && ls" },
			},
			{ text: "Wrote parser.txt." },
		],
		LEADTASK: plain
			? [
					{
						tool: "bash",
						input: { command: "echo notes > notes.txt" },
					},
					{ text: "Added notes.txt myself." },
				]
			: [
					{
						tool: "agent",
						input: {
							role: "writer",
							title: "Write the parser",
							brief: WRITER_BRIEF,
						},
					},
					{
						text: "A writer is building parser.txt; I will confirm when it reports.",
					},
				],
	}),
);
writeFileSync(join(out, "model-delay-ms"), "0");

async function waitFor(c: Cdp, expression: string, timeoutMs = 30_000) {
	const end = Date.now() + timeoutMs;
	for (;;) {
		try {
			if (await c.eval<boolean>(`Boolean(${expression})`, false)) return true;
		} catch {
			// navigating
		}
		if (Date.now() > end) return false;
		await delay(100);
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
async function shot(c: Cdp, name: string) {
	const { data } = await c.send<{ data: string }>("Page.captureScreenshot", {
		format: "png",
	});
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
async function attach(p: number) {
	const target = await pageTarget(p, 90_000);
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
			// As the development app runs: no local-first store (helpers keep
			// their text on the server; the stack runs with --no-local-first).
			// --local-first: the app (and the stack, started without --no-local-first) run
			// with the flag on: the chat is content-free on the server.
			...(values["local-first"] ? { YTIMESY_LOCAL_FIRST: "*" } : {}),
			YTIMESY_DEV_AUTO_RECOVERY_FILE: join(work, "recovery.txt"),
			YTIMESY_DEV_AUTO_CONFIRM: "1",
			YTIMESY_DEV_HIDE_WINDOW: "1",
			YTIMESY_STATE_DIR: join(work, "state"),
		},
	});
	launched.push(app);
	return app;
};

try {
	{
		const app = start();
		const c = await attach(port);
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

	const app = start();
	const c = await attach(port);
	await waitFor(c, `document.querySelector('textarea')`, 60_000);
	await delay(3000);
	await c.send("Page.navigate", { url: stack.origin });
	await waitFor(c, COMPOSER, 60_000);
	await delay(3000);
	await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
	await chooseLocal(c);
	await c.eval(`${COMPOSER}.focus()`, false);
	await c.send("Input.insertText", { text: LEAD });
	for (let i = 0; i < 4; i++) {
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
	await waitFor(c, `location.pathname.startsWith('/thread/')`, 30_000);
	results.url = await c.eval<string>("location.pathname", false);
	// Project Y was turned off in the stack's database (this proof is of the
	// builder lead: Y has no file tools).
	const writerReport = async () => {
		for (let i = 0; i < 240; i++) {
			const row = (
				await db.query(
					`select task_summary from agent_session where agent_role='writer' and task_summary is not null order by created_at desc limit 1`,
				)
			).rows[0] as { task_summary: string } | undefined;
			if (row) return row.task_summary;
			await delay(500);
		}
		return null;
	};
	const refused = plain;
	if (refused) {
		results.finalAnswerShown = await waitFor(
			c,
			`document.body.innerText.includes("Added notes.txt myself.")`,
			90_000,
		);
	} else {
		results.writerReport = await writerReport();
	}
	// The woken lead commits the writer's file with its turn: wait for that commit.
	for (let i = 0; i < 180; i++) {
		const names = git(repo, "branch", "--list", "ytimesy/local-*")
			.split("\n")
			.map((line) => line.replace(/^[*+ ]+/, "").trim())
			.filter((name) => name && !name.includes("-ag-"));
		const tip = names[0]
			? git(repo, "show", "--name-only", "--format=", names[0])
			: "";
		if (tip.includes(refused ? "notes.txt" : "parser.txt")) break;
		await delay(500);
	}
	await delay(2000);
	await shot(c, "1-final");
	const branches = git(repo, "branch", "--list", "ytimesy/local-*")
		.split("\n")
		.map((line) => line.replace(/^[*+ ]+/, "").trim())
		.filter(Boolean);
	const chatBranch = branches.find((name) => !name.includes("-ag-")) ?? "";
	const helperBranch = branches.find((name) => name.includes("-ag-"));
	results.branches = branches;
	const worktree = join(
		work,
		"code",
		".ytimesy-worktrees",
		`app-${chatBranch.replace("ytimesy/local-", "")}`,
	);
	results.chatBranch = chatBranch;
	const file = refused ? "notes.txt" : "parser.txt";
	results.chatBranchFiles = chatBranch
		? git(repo, "show", "--name-only", "--format=", chatBranch)
		: "";
	results.chatBranchTip = chatBranch
		? git(
				repo,
				"log",
				"-1",
				"--format=author=%an <%ae> committer=%cn <%ce> trailers=%(trailers:key=Co-authored-by,valueonly,separator=;)",
				chatBranch,
			)
		: "";
	results.chatBranchCommitted = results.chatBranchFiles === file;
	results.worktreeStatus = existsSync(worktree)
		? git(worktree, "status", "--porcelain")
		: "(no worktree)";
	results.helperBranch = helperBranch ?? null;
	results.userCheckoutBranch = git(repo, "branch", "--show-current");
	results.userCheckoutStatus = git(repo, "status", "--porcelain");
	const asked = readFileSync(join(out, "model-requests.jsonl"), "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => {
			const { body } = JSON.parse(line) as { body: string };
			try {
				const parsed = JSON.parse(body) as { tools?: { name: string }[] };
				return (parsed.tools ?? []).map((tool) => tool.name);
			} catch {
				return [];
			}
		});
	results.firstRequestOffersAgentTool = asked[0]?.includes("agent") ?? null;

	// The Diffs panel: open the right panel and read its summary.
	const wide = `document.querySelector('.workspace-inspector') && document.querySelector('.workspace-inspector').getBoundingClientRect().width > 300`;
	if (!(await waitFor(c, wide, 3000)))
		await c
			.eval(
				`document.querySelector('.workspace-inspector-toggle').click()`,
				false,
			)
			.catch(() => undefined);
	await waitFor(c, wide, 20_000);
	await delay(1500);
	await clickText(c, ".inspector-tabs button, [role=tab]", "Diffs").catch(
		() => undefined,
	);
	await delay(2500);
	await shot(c, "2-diffs");
	results.diffsPanelText = await c.eval<string>(
		`(document.querySelector('.workspace-inspector')?.innerText || '').slice(0, 600)`,
		false,
	);
	results.requests = readFileSync(join(out, "model-requests.jsonl"), "utf8")
		.split("\n")
		.filter(Boolean).length;
	await app.quit();
} catch (error) {
	results.error = String(error);
} finally {
	await db.end().catch(() => undefined);
	for (const app of launched) app.kill();
	if (existsSync(join(out, "model-script.json")))
		rmSync(join(out, "model-script.json"));
}
console.log(JSON.stringify(results, null, 2));
writeFileSync(join(work, "results.json"), JSON.stringify(results, null, 2));
