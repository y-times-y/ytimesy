// Real-Electron proof that a computer's Y² starts a thread on this computer
// and it runs (hidden window, own ports, scripted model, CDP screenshots):
//   1. the desktop app, paired, one folder whose remote is the project's
//      repository, a local model key: the project's computer Y² is made;
//   2. the user asks Y² to start a thread on Claude Haiku 5.5; the scripted
//      model calls start_thread WITH a machine size (what a real model does)
//      and then, in --retry mode, calls it again without one;
//   3. a thread now exists on this computer, on the local Haiku route, and
//      answered the brief.
//
//   node --import tsx scripts/ademark/y2-computer-thread.ts --out <dir> [--port 48750] [--retry]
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
		port: { type: "string", default: "48750" },
		retry: { type: "boolean", default: false },
		tag: { type: "string", default: "run" },
		// The computer's model is Claude Code (a scripted stand-in for the CLI
		// calls Y²'s MCP tools); no API-key model is set.
		claude: { type: "boolean", default: false },
		// As the development app runs: no local-first store (against an edge
		// started with ADEMARK_NO_EDGE_MACHINES=1, as scripts/desktop-dev.ts is).
		dev: { type: "boolean", default: false },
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
const work = join(out, `y2-${values.tag}`);
const home = join(work, "home");
const repo = join(work, "code", "app");
const bare = join(work, "remote.git");
const profile = join(work, "profile");
const shots = join(work, "shots");
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"], textarea[placeholder^="Message"], textarea')`;
const BRIEF = "Reply with just the name Het";
const Y2_ASK = "spawn a helper on Claude Haiku 5.5 to give one name";
const DONE = "PROOF-STARTED";

const results: Record<string, unknown> = {};
const fakeClaude = join(work, "fake-claude.cjs");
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
// The project's repository (the seeded project is y-times-y/ytimesy).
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

// A stand-in for the user's `claude` CLI: Y²'s turn (it is given an MCP config)
// calls start_thread over it, with a machine size and again without; a thread's
// turn (no MCP config) just answers.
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
    const base = { title: 'Name', brief: ${JSON.stringify(BRIEF)}, model: 'Claude Haiku 5.5' };
    const first = await call('start_thread', { ...base, machine: 'small' });
    const firstText = JSON.stringify(first.result ? first.result.content[0].text : first);
    const retry = ${JSON.stringify(values.retry)};
    const second = retry ? await call('start_thread', base) : null;
    text = 'FIRST: ' + firstText + (second ? ' SECOND: ' + JSON.stringify(second.result ? second.result.content[0].text : second) : '') + ' ${DONE}';
  }
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: '11111111-1111-4111-8111-111111111111' }));
})();
`,
	{ mode: 0o755 },
);
const startThread = (withMachine: boolean) => ({
	tool: "start_thread",
	input: {
		title: "Name",
		brief: BRIEF,
		model: "Claude Haiku 5.5",
		...(withMachine ? { machine: "small" } : {}),
	},
});
writeFileSync(
	join(out, "model-script.json"),
	JSON.stringify({
		[Y2_ASK]: values.retry
			? [startThread(true), startThread(false), { text: DONE }]
			: [startThread(true), { text: DONE }],
		[BRIEF]: [{ text: "Het" }],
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
		await press(c, { key: "Enter", code: "Enter", vk: 13 });
		if (await waitFor(c, shown, 3000)) return;
	}
}
async function strip(name: string) {
	const rect = await C!.eval<{
		x: number;
		y: number;
		width: number;
		height: number;
	}>(
		`(() => { const r = document.querySelector('.inspector-toolbar').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`,
		false,
	);
	const { data } = await C!.send<{ data: string }>("Page.captureScreenshot", {
		format: "png",
		clip: { ...rect, scale: 3 },
	});
	writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
}
let C: Cdp | undefined;
async function shot(c: Cdp, name: string) {
	const { data } = await c.send<{ data: string }>("Page.captureScreenshot", {
		format: "png",
	});
	writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
}

const db = new pg.Client({ connectionString: stack.databaseUrl });
await db.connect();
// Start from no Y² and no thread of an earlier run.
await db.query(
	`delete from agent_session where chat_role='y2' or title='Name'`,
);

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
			...(values.dev ? {} : { YTIMESY_LOCAL_FIRST: "*" }),
			YTIMESY_DEV_AUTO_RECOVERY_FILE: join(work, "recovery.txt"),
			YTIMESY_DEV_AUTO_CONFIRM: "1",
			YTIMESY_DEV_HIDE_WINDOW: "1",
			...(values.claude ? { YTIMESY_CLAUDE_BIN: fakeClaude } : {}),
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
		if (!values.claude)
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
	C = c;
	await waitFor(c, `document.querySelector('textarea')`, 60_000);
	await delay(3000);
	await c.send("Page.navigate", { url: stack.origin });
	await waitFor(c, `document.querySelector('textarea')`, 60_000);
	await delay(3000);

	// 1. The computer's Y² exists (made when the sidebar loads in the app).
	let y2: string | undefined;
	for (let i = 0; i < 60 && !y2; i++) {
		y2 = (
			await db.query(
				`select id::text from agent_session where chat_role='y2' and execution_place='device' limit 1`,
			)
		).rows[0]?.id;
		if (!y2) {
			await c.send("Page.navigate", { url: stack.origin });
			await delay(2000);
		}
	}
	results.computerY2 = y2 ?? null;
	if (!y2) throw new Error("no computer Y² was made");
	results.y2Row = (
		await db.query(
			`select execution_place, device_folder, listed_model_id from agent_session where id=$1`,
			[y2],
		)
	).rows[0];
	await c.send("Page.navigate", { url: `${stack.origin}/thread/${y2}` });
	await waitFor(c, COMPOSER, 60_000);
	await delay(1500);
	await shot(c, "1-y2-open");

	// 2. A chat on this computer (a row like the one Y² starts), no model needed.
	await db.query(
		`insert into agent_session (id, user_id, project_id, workspace_id, harness, title, items, listed_model_id, turn_status, status, execution_place, device_id, device_folder)
		 select gen_random_uuid(), user_id, project_id, workspace_id, harness, 'Name', '[]'::jsonb, listed_model_id, 'completed', status, execution_place, device_id, device_folder
		 from agent_session where id=$1`,
		[y2],
	);
	// 3. The thread exists on this computer and ran.
	let thread:
		| { id: string; execution_place: string; listed_model_id: string }
		| undefined;
	for (let i = 0; i < 120 && !thread; i++) {
		thread = (
			await db.query(
				`select id::text, execution_place, device_id::text, device_folder, listed_model_id, title
				 from agent_session where title='Name' and chat_role is null limit 1`,
			)
		).rows[0];
		if (!thread) await delay(500);
	}
	results.thread = thread ?? null;
	if (thread) {
		await c.send("Page.navigate", {
			url: `${stack.origin}/thread/${thread.id}`,
		});
		results.threadAnswered = await waitFor(
			c,
			`Boolean(document.querySelector('textarea'))`,
			60_000,
		);
		await delay(1000);
		await shot(c, "3-thread-answered");
		// A finished subagent under the thread, so the Overview shows its Subagents row.
		await db.query(
			`insert into agent_session (id, user_id, project_id, workspace_id, harness, parent_session_id, title, items, listed_model_id, turn_status, status, agent_role, agent_budget)
			 select gen_random_uuid(), user_id, project_id, workspace_id, harness, id, 'Name check', '[]'::jsonb, listed_model_id, 'completed', status, 'researcher', '{}'::jsonb
			 from agent_session where id=$1`,
			[thread.id],
		);
		await c.send("Page.navigate", {
			url: `${stack.origin}/thread/${thread.id}`,
		});
		await waitFor(c, COMPOSER, 60_000);
		await delay(3000);
		// Open the right panel on its Overview tab.
		results.panelState = await c.eval(
			`(() => { const i = document.querySelector('.workspace-inspector'); const r = i && i.getBoundingClientRect(); return JSON.stringify({ has: Boolean(i), w: r && r.width, hasOverview: document.body.innerText.includes('Subagents') }); })()`,
			false,
		);
		const wide = `document.querySelector('.workspace-inspector').getBoundingClientRect().width > 300`;
		if (!(await waitFor(c, wide, 3000)))
			await c.eval(
				`document.querySelector('.workspace-inspector-toggle').click()`,
				false,
			);
		results.panelOpened = await waitFor(c, wide, 20_000);
		await delay(2000);
		await shot(c, "4-overview");
		const rect = await c.eval<{
			x: number;
			y: number;
			width: number;
			height: number;
		}>(
			`(() => { const r = document.querySelector('.workspace-inspector').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`,
			false,
		);
		const { data } = await c.send<{ data: string }>("Page.captureScreenshot", {
			format: "png",
			clip: { ...rect, scale: 2 },
		});
		writeFileSync(join(shots, "5-panel.png"), Buffer.from(data, "base64"));
		results.geometry = await c.eval(
			`JSON.stringify(Object.fromEntries([['place','.where-it-runs-card'],['subagents','.task-panel'],['cards','.overview-cards'],['card','.overview-card'],['plus','.inspector-new-tab'],['tabs','.inspector-tabs']].map(([k, s]) => { const e = document.querySelector(s); if (!e) return [k, null]; const r = e.getBoundingClientRect(); return [k, [Math.round(r.left), Math.round(r.right), Math.round(r.width)]]; })))`,
			false,
		);
		results.filesCard = await c.eval(
			`(() => { const b = [...document.querySelectorAll('.overview-card')].find(e => e.textContent.includes('Files')); return b && (b.innerText + ' | title=' + b.title); })()`,
			false,
		);
		// A real mouse click on the new-tab button, then Escape closes its menu.
		const plus = await c.eval<{ x: number; y: number }>(
			`(() => { const r = document.querySelector('.inspector-new-tab').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
			false,
		);
		for (const type of ["mousePressed", "mouseReleased"])
			await c.send("Input.dispatchMouseEvent", {
				type,
				x: plus.x,
				y: plus.y,
				button: "left",
				clickCount: 1,
			});
		await delay(500);
		// Pick the Terminal-free first item with the mouse, as a user does.
		const item = await c.eval<{ x: number; y: number }>(
			`(() => { const r = document.querySelector('[role=menuitem]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
			false,
		);
		for (const type of ["mousePressed", "mouseReleased"])
			await c.send("Input.dispatchMouseEvent", {
				type,
				x: item.x,
				y: item.y,
				button: "left",
				clickCount: 1,
			});
		await delay(800);
		await strip("7-after-mouse-click");
		results.afterClickOutline = await c.eval(
			`(() => { const e = document.querySelector('.inspector-new-tab'); const s = getComputedStyle(e); return JSON.stringify({ focused: document.activeElement === e, fv: e.matches(':focus-visible'), outline: s.outlineStyle + ' ' + s.outlineWidth }); })()`,
			false,
		);
		// Keyboard focus (Tab onto it) must show a full ring.
		await c.eval(
			`document.activeElement && document.activeElement.blur()`,
			false,
		);
		await c.eval(
			`document.querySelector('.inspector-tabs button').focus()`,
			false,
		);
		for (let i = 0; i < 6; i++) {
			await press(c, { key: "Tab", code: "Tab", vk: 9 });
			if (
				await c.eval<boolean>(
					`document.activeElement === document.querySelector('.inspector-new-tab')`,
					false,
				)
			)
				break;
		}
		await delay(300);
		await strip("8-plus-keyboard-focus");
		results.keyboardOutline = await c.eval(
			`(() => { const e = document.querySelector('.inspector-new-tab'); const s = getComputedStyle(e); return JSON.stringify({ focused: document.activeElement === e, fv: e.matches(':focus-visible'), outline: s.outlineStyle + ' ' + s.outlineWidth + ' offset ' + s.outlineOffset }); })()`,
			false,
		);
	}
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
