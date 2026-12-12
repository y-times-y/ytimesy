// Real-Electron proof that an edit in the chat opens its diff, hidden window,
// own ports:
//   A. a cloud chat (seeded items, no workspace: the chat's own diffs):
//      clicking an edit card's file name (a file-change row and an Edit tool
//      call) opens Changes focused on that file, scrolled to it; an Edit whose
//      file has no diff opens Files; a file named in the answer opens Files;
//   B. a chat on this computer (scripted model): the agent's edit is committed
//      by the turn, and its card's file name opens Changes on that file.
//
//   node --import tsx scripts/ademark/edit-diff-proof.ts --out <dir> [--port 48743]
//
// Needs stack.ts running in the same --out, and ADEMARK_APP / ADEMARK_APP_DIR
// for the unpackaged app. Kills only what it started. Screenshots are CDP page
// captures only (never the screen).
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import { chatWorktreePlace } from "../../src/server/jobs/device-workspace";
import { Cdp, type Launched, launch, pageTarget } from "./lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "48743" },
		"stack-port": { type: "string", default: "8843" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	cookie: string;
	modelUrl: string;
	threads: string[];
};
const port = Number(values.port);
const work = join(out, "edit-diff");
const home = join(work, "home");
const repo = join(work, "code", "app");
const profile = join(work, "profile");
const shots = join(work, "shots");
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"]')`;
const results: Record<string, unknown> = {};
const gitEnv = {
	...process.env,
	HOME: home,
	GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
	GIT_AUTHOR_NAME: "Proof User",
	GIT_AUTHOR_EMAIL: "proof-user@example.com",
	GIT_COMMITTER_NAME: "Proof User",
	GIT_COMMITTER_EMAIL: "proof-user@example.com",
};
const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, env: gitEnv, encoding: "utf8" }).trim();

rmSync(work, { recursive: true, force: true });
mkdirSync(join(repo, "src"), { recursive: true });
mkdirSync(home, { recursive: true });
mkdirSync(shots, { recursive: true });
writeFileSync(join(home, ".gitconfig"), "");
git(repo, "init", "--quiet", "-b", "main");
writeFileSync(join(repo, "README.md"), "# proof app\n");
writeFileSync(
	join(repo, "src", "app.ts"),
	`${Array.from({ length: 40 }, (_, i) => `export const line${i} = ${i};`).join(
		"\n",
	)}\n`,
);
git(repo, "add", ".");
git(repo, "commit", "--quiet", "-m", "first");
const realRepo = realpathSync(repo);

// A. The seeded cloud chat: a turn that read, edited and changed eight files.
const longPreview = (name: string) =>
	`@@ -1,12 +1,12 @@\n${Array.from({ length: 12 }, (_, i) => (i === 5 ? `-const ${name}Old = ${i};\n+const ${name}New = ${i};` : ` const ${name}${i} = ${i};`)).join("\n")}\n`;
const FILES = [
	"src/alpha.ts",
	"src/beta.ts",
	"src/gamma.ts",
	"src/delta.ts",
	"src/epsilon.ts",
	"src/zeta.ts",
	"src/eta.ts",
	"src/theta.ts",
	"src/iota.ts",
	"src/kappa.ts",
	"src/lambda.ts",
	"src/mu.ts",
	"src/nu.ts",
	"src/lib/target.ts",
];
const cloudChat = stack.threads[0];
const cloudItems = [
	{
		kind: "userMessage",
		id: "00000000-0000-4000-8000-00000000e001",
		text: "Rename the constants in src.",
	},
	{
		kind: "dynamicToolCall",
		id: "call-read",
		tool: "Read",
		status: "completed",
		input: JSON.stringify({ file_path: "/workspace/repo/src/lib/target.ts" }),
		output: JSON.stringify("const target5 = 5;"),
	},
	{
		kind: "dynamicToolCall",
		id: "call-edit",
		tool: "Edit",
		status: "completed",
		input: JSON.stringify({
			file_path: "/workspace/repo/src/lib/target.ts",
			old_string: "const targetOld = 5;",
			new_string: "const targetNew = 5;",
		}),
		output: JSON.stringify("ok"),
	},
	{
		kind: "dynamicToolCall",
		id: "call-edit-gone",
		tool: "Edit",
		status: "completed",
		input: JSON.stringify({
			file_path: "/workspace/repo/src/reverted.ts",
			old_string: "a",
			new_string: "b",
		}),
		output: JSON.stringify("ok"),
	},
	{
		kind: "agentMessage",
		id: "agent-e001",
		text: "Renamed the constants. The main one is in `src/lib/target.ts`.",
		phase: "final_answer",
	},
	{
		kind: "fileChange",
		id: "turn-e001:changes",
		status: "completed",
		changes: FILES.map((path) => ({
			path,
			change: "update",
			additions: 1,
			deletions: 1,
			preview: longPreview(path.split("/").at(-1)?.split(".")[0] ?? "x"),
		})),
	},
];
{
	const client = new pg.Client({
		connectionString: `postgres://rehearsal:rehearsal@127.0.0.1:55432/ademark_${values["stack-port"]}`,
	});
	await client.connect();
	await client.query(
		`update agent_session set items=$2::jsonb, title='Edit diff proof', updated_at=now() where id=$1`,
		[cloudChat, JSON.stringify(cloudItems)],
	);
	await client.end();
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
/** A real pointer press and release at the element's centre. */
async function realClick(c: Cdp, element: string) {
	await c.eval(`(${element}).scrollIntoView({ block: "center" })`, false);
	await delay(200);
	const box = await c.eval<{ x: number; y: number }>(
		`(() => { const r = (${element}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
		false,
	);
	for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
		await c.send("Input.dispatchMouseEvent", {
			type,
			x: box.x,
			y: box.y,
			button: "left",
			clickCount: 1,
			buttons: type === "mousePressed" ? 1 : 0,
		});
}
async function shot(c: Cdp, name: string) {
	const { data } = await c.send<{ data: string }>("Page.captureScreenshot", {
		format: "png",
	});
	writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
}
async function attach(p: number) {
	const target = await pageTarget(p, 90_000);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Network.enable");
	await c.send("Emulation.setDeviceMetricsOverride", {
		width: 1440,
		height: 900,
		deviceScaleFactor: 1,
		mobile: false,
	});
	return c;
}
/** Which side panel shows, and the Changes panel's focused file. */
const PANEL = `(() => {
	const inspector = document.querySelector('#workspace-inspector');
	const open = inspector && !inspector.inert;
	const diff = document.querySelector('.diff-inspector');
	const files = document.querySelector('.files-inspector');
	const selected = diff?.querySelector('.diff-file[data-selected="true"]');
	let visible = null;
	if (selected) {
		let panel = selected.parentElement;
		while (panel && !(['auto','scroll'].includes(getComputedStyle(panel).overflowY) && panel.scrollHeight > panel.clientHeight)) panel = panel.parentElement;
		const r = selected.getBoundingClientRect();
		const p = (panel ?? document.documentElement).getBoundingClientRect();
		visible = r.top >= p.top - 1 && r.top < p.bottom;
	}
	return {
		open: Boolean(open),
		view: diff ? 'diff' : files ? 'files' : 'other',
		focused: selected?.querySelector('summary')?.getAttribute('title') ?? null,
		focusedOpen: selected ? selected.open : null,
		focusedInView: visible,
		openFiles: diff ? [...diff.querySelectorAll('.diff-file[open] summary')].map(s => s.getAttribute('title')) : [],
		filesSelected: files ? (document.querySelector('.file-tree-file[aria-selected="true"], .file-tree-file[data-selected="true"]')?.textContent ?? document.querySelector('.files-inspector')?.innerText.slice(0, 120)) : null,
	};
})()`;
const panel = (c: Cdp) => c.eval<Record<string, unknown>>(PANEL, false);
async function closeInspector(c: Cdp) {
	if (
		await c.eval<boolean>(
			`!document.querySelector('#workspace-inspector')?.inert`,
			false,
		)
	) {
		await press(c, { key: "b", code: "KeyB", vk: 66, modifiers: 5 });
		await waitFor(
			c,
			`document.querySelector('#workspace-inspector')?.inert`,
			5000,
		);
	}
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
			YTIMESY_LOCAL_FIRST: "*",
			YTIMESY_DEV_AUTO_RECOVERY_FILE: join(work, "recovery.txt"),
			YTIMESY_DEV_AUTO_CONFIRM: "1",
			YTIMESY_DEV_HIDE_WINDOW: "1",
			GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
			GIT_AUTHOR_NAME: "Proof User",
			GIT_AUTHOR_EMAIL: "proof-user@example.com",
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
	await waitFor(c, COMPOSER, 60_000);
	await delay(1500);

	// A. The cloud chat.
	await c.send("Page.navigate", { url: `${stack.origin}/thread/${cloudChat}` });
	results.cloudChatShown = await waitFor(
		c,
		`document.querySelector('.session-activity[data-kind="fileChange"]')`,
		60_000,
	);
	await delay(1500);
	await closeInspector(c);
	await shot(c, "A1-cloud-before");
	const ROW = (name: string) =>
		`[...document.querySelectorAll('.session-activity[data-kind="fileChange"] .session-file-open')].find(b => b.dataset.path.endsWith(${JSON.stringify(name)}))`;
	results.cloudRowTitle = await c.eval<string>(
		`(${ROW("lib/target.ts")})?.title`,
		false,
	);
	await realClick(c, ROW("lib/target.ts"));
	await waitFor(c, `document.querySelector('.diff-inspector')`, 15_000);
	await delay(1500);
	results.cloudFileChangeClick = await panel(c);
	await shot(c, "A2-cloud-filechange-click");

	// The Edit tool call: its card is in the folded work row.
	await closeInspector(c);
	await c.eval(
		`(() => { const w = document.querySelector('details.session-work'); if (w && !w.open) w.querySelector('summary').click(); })()`,
		false,
	);
	await waitFor(
		c,
		`document.querySelector('.session-tool-target-open')`,
		10_000,
	);
	await delay(300);
	results.editCardButtons = await c.eval<unknown>(
		`[...document.querySelectorAll('.session-tool-target-open')].map(b => ({ path: b.dataset.path, title: b.title }))`,
		false,
	);
	results.readCardHasButton = await c.eval<boolean>(
		`[...document.querySelectorAll('.session-activity[data-kind="dynamicToolCall"]')].some(a => a.querySelector('.session-tool-verb')?.textContent === 'Read' && a.querySelector('.session-tool-target-open'))`,
		false,
	);
	await shot(c, "A3-cloud-tool-cards");
	const EDIT = (name: string) =>
		`[...document.querySelectorAll('.session-tool-target-open')].find(b => b.dataset.path.endsWith(${JSON.stringify(name)}))`;
	await realClick(c, EDIT("lib/target.ts"));
	await waitFor(c, `document.querySelector('.diff-inspector')`, 15_000);
	await delay(1500);
	results.cloudEditCallClick = await panel(c);
	results.editCardStayedClosed = await c.eval<boolean>(
		`!(${EDIT("lib/target.ts")}).closest('details').open`,
		false,
	);
	await shot(c, "A4-cloud-edit-call-click");

	await closeInspector(c);
	await realClick(c, EDIT("reverted.ts"));
	await waitFor(c, `document.querySelector('.files-inspector')`, 15_000);
	await delay(1500);
	results.cloudEditWithoutDiffClick = await panel(c);
	await shot(c, "A5-cloud-edit-no-diff-click");

	await closeInspector(c);
	const PROSE = `[...document.querySelectorAll('.session-message[data-role="assistant"] .session-file-open')].find(b => b.dataset.path.endsWith('target.ts'))`;
	results.proseMentionFound = await waitFor(c, PROSE, 5000);
	if (results.proseMentionFound) {
		await realClick(c, PROSE);
		await waitFor(c, `document.querySelector('.files-inspector')`, 15_000);
		await delay(1500);
		results.cloudProseClick = await panel(c);
		await shot(c, "A6-cloud-prose-click");
	}

	// B. A chat on this computer: the agent edits, the turn commits it.
	await closeInspector(c);
	await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
	await waitFor(
		c,
		`document.querySelector('textarea[placeholder^="What would you like"]')`,
	);
	await delay(1500);
	results.placeControls = await c.eval<unknown>(
		`[...document.querySelectorAll('button')].filter(b => /This computer|Cloud/.test(b.textContent)).map(b => b.outerHTML.slice(0, 200))`,
		false,
	);
	// "This computer" in the new chat's place toggle.
	for (let attempt = 0; attempt < 10; attempt++) {
		if (
			await c.eval<boolean>(
				`(() => { const b = [...document.querySelectorAll('button')].find(e => e.textContent.trim() === 'This computer'); if (!b) return false; b.click(); return true; })()`,
				false,
			)
		)
			break;
		await delay(500);
	}
	await waitFor(c, `document.querySelector('#session-harness-select')`);
	for (let attempt = 0; attempt < 8; attempt++) {
		await c.eval(
			`document.querySelector('#session-harness-select')?.click()`,
			false,
		);
		if (
			await waitFor(
				c,
				`document.querySelector('[data-local-source] [data-model-option]')`,
				6000,
			)
		)
			break;
	}
	await c.eval(
		`(() => { const all = [...document.querySelectorAll('[data-local-source] [data-model-option]')]; const src = (e) => e.closest('[data-local-source]').getAttribute('data-local-source'); (all.find(e => !/claude/i.test(src(e) + e.textContent)) || all[0]).click(); })()`,
		false,
	);
	await waitFor(c, `document.querySelector('[data-kind=local-folder]')`);
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	await c.eval(`${COMPOSER}.focus()`, false);
	await c.send("Input.insertText", { text: "proof hello" });
	for (let i = 0; i < 3; i++) {
		await delay(400);
		await enter(c);
		if (
			await waitFor(
				c,
				`!document.querySelector('textarea[placeholder^="What would you like"]')`,
				6000,
			)
		)
			break;
	}
	let chatId = "";
	let worktree = "";
	for (let i = 0; i < 120; i++) {
		const url = await c.eval<string>("location.href", false);
		chatId = url.split("/thread/")[1]?.split(/[?#]/)[0] ?? "";
		if (chatId) {
			worktree = chatWorktreePlace(realRepo, chatId).directory;
			if (existsSync(worktree)) break;
		}
		await delay(500);
	}
	if (!existsSync(worktree)) throw new Error(`no worktree for ${chatId}`);
	await waitFor(
		c,
		`!document.querySelector('.session-working') && ${COMPOSER}`,
		60_000,
	);
	await delay(1500);
	const headBefore = git(worktree, "rev-parse", "HEAD");
	// The "agent's" edit, then the next turn commits it.
	writeFileSync(
		join(worktree, "src", "app.ts"),
		readFileSync(join(worktree, "src", "app.ts"), "utf8").replace(
			"export const line30 = 30;",
			"export const line30 = 3000; // edited by the agent",
		),
	);
	await c.eval(`${COMPOSER}?.focus()`, false);
	await c.send("Input.insertText", { text: "second message" });
	await delay(400);
	await enter(c);
	let committed = false;
	for (let i = 0; i < 120 && !committed; i++) {
		await delay(500);
		committed = git(worktree, "rev-parse", "HEAD") !== headBefore;
	}
	results.localTurnCommitted = committed;
	results.localEditCardShown = await waitFor(
		c,
		`document.querySelector('.session-activity[data-kind="fileChange"] .session-file-open')`,
		30_000,
	);
	await delay(1000);
	await closeInspector(c);
	await shot(c, "B1-local-before");
	results.localRowTitle = await c.eval<string>(
		`document.querySelector('.session-activity[data-kind="fileChange"] .session-file-open')?.title`,
		false,
	);
	await realClick(
		c,
		`document.querySelector('.session-activity[data-kind="fileChange"] .session-file-open')`,
	);
	await waitFor(c, `document.querySelector('.diff-inspector')`, 15_000);
	await delay(1500);
	results.localFileChangeClick = await panel(c);
	results.localDiffShowsEdit = await c.eval<boolean>(
		`document.querySelector('.diff-file[data-selected="true"]')?.innerText.includes('edited by the agent')`,
		false,
	);
	await shot(c, "B2-local-filechange-click");
	await app.quit();
} finally {
	for (const app of launched) app.kill();
	console.log(JSON.stringify(results, null, 2));
	writeFileSync(join(work, "results.json"), JSON.stringify(results, null, 2));
}
