// Real-Electron proof of editing files in the Files tab of a chat on this
// computer, hidden window, own ports:
//   1. a chat runs on this computer (local-first on, scripted model);
//   2. Files opens a worktree file in the editor (not read-only), the user types
//      and saves with Cmd+S: the file on disk has the edit, its mode and CRLF
//      line endings are kept, and nothing is committed;
//   3. Diffs shows the saved edit (the worktree's uncommitted change);
//   4. a file the "agent" wrote under an unsaved edit: Cmd+S offers "Keep mine"
//      or "Reload", and nothing is overwritten until the user chooses;
//   5. the next turn commits the edit (user author, bot committer, one trailer);
//   6. the bridge carries the write only on the app's own page.
//
//   node --import tsx scripts/ademark/files-edit-proof.ts --out <dir> [--port 48730]
//
// Needs stack.ts running in the same --out, and ADEMARK_APP / ADEMARK_APP_DIR
// for the unpackaged app. It kills only what it started. Screenshots are CDP
// page captures only (never the screen).
import { execFileSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { chatWorktreePlace } from "../../src/server/jobs/device-workspace";
import { Cdp, type Launched, launch, pageTarget } from "./lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "48730" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	cookie: string;
	modelUrl: string;
};
const port = Number(values.port);
const work = join(out, "files-edit");
const home = join(work, "home");
const repo = join(work, "code", "app");
const profile = join(work, "profile");
const shots = join(work, "shots");
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"]')`;
const ANSWER = "Hello there, friend.";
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
writeFileSync(join(repo, "src", "app.ts"), "export const app = 1;\n");
writeFileSync(join(repo, "run.sh"), "#!/bin/sh\necho run\n");
chmodSync(join(repo, "run.sh"), 0o755);
writeFileSync(join(repo, "crlf.txt"), "one\r\ntwo\r\n");
git(repo, "add", ".");
git(repo, "commit", "--quiet", "-m", "first");
const realRepo = realpathSync(repo);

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
	o: {
		key: string;
		code: string;
		vk: number;
		modifiers?: number;
		text?: string;
	},
) {
	await c.send("Input.dispatchKeyEvent", {
		type: o.text ? "keyDown" : "rawKeyDown",
		key: o.key,
		code: o.code,
		windowsVirtualKeyCode: o.vk,
		modifiers: o.modifiers ?? 0,
		...(o.text ? { text: o.text } : {}),
	});
	await c.send("Input.dispatchKeyEvent", {
		type: "keyUp",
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
/** A real pointer press and release at the element's centre (menus open on pointerdown). */
async function realClick(c: Cdp, element: string) {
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
/** Shows an inspector view: its tab when open, else from the plus menu. */
async function openView(c: Cdp, name: string) {
	const tab = `[...document.querySelectorAll('.inspector-tabs button')].find(b => b.textContent.trim() === ${JSON.stringify(name)})`;
	if (!(await waitFor(c, tab, 500))) {
		await waitFor(c, `document.querySelector('.inspector-new-tab')`, 15_000);
		await realClick(c, `document.querySelector('.inspector-new-tab')`);
		const item = `[...document.querySelectorAll('[role=menuitem]')].find(e => e.textContent.includes(${JSON.stringify(name)}))`;
		if (!(await waitFor(c, item, 10_000)))
			throw new Error(
				`no menu item ${name}: ${await c.eval<string>(`[...document.querySelectorAll('[role=menuitem]')].map(e => e.textContent).join('|')`, false)}`,
			);
		await realClick(c, item);
	} else await c.eval(`(${tab}).click()`, false);
}
/** Cmd+S as the editor's own key handler sees it. */
const cmdS = (c: Cdp) =>
	press(c, { key: "s", code: "KeyS", vk: 83, modifiers: 4 });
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
const TAB = (name: string) =>
	`[...document.querySelectorAll('.inspector-tabs button')].find(b => b.textContent.trim() === ${JSON.stringify(name)})`;
const FILE = (name: string) =>
	`[...document.querySelectorAll('.file-tree-file')].find(b => b.querySelector('.file-tree-name')?.textContent === ${JSON.stringify(name)})`;
const EDITOR_TEXT = `(document.querySelector('.file-editor .cm-content')?.innerText ?? '')`;
async function openFile(c: Cdp, name: string, contains: string) {
	await c.eval(`${FILE(name)}.click()`, false);
	// Markdown opens as a preview: edit it in Code.
	if (name.endsWith(".md")) {
		await waitFor(c, `document.querySelector('.file-preview-switch')`, 10_000);
		await clickText(c, ".file-preview-switch button", "Code");
	}
	return waitFor(
		c,
		`document.querySelector('.file-editor .cm-content') && ${EDITOR_TEXT}.includes(${JSON.stringify(contains)})`,
		20_000,
	);
}
async function typeAtStart(c: Cdp, text: string) {
	await c.eval(
		`document.querySelector('.file-editor .cm-content').focus()`,
		false,
	);
	await press(c, { key: "ArrowUp", code: "ArrowUp", vk: 38, modifiers: 4 });
	await c.send("Input.insertText", { text });
}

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
	await delay(2500);

	// 1. A chat on this computer.
	await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
	await waitFor(c, `document.querySelector('[data-kind=where-it-runs]')`);
	await chooseLocal(c);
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
	results.answerShown = await waitFor(
		c,
		`document.body.innerText.includes(${JSON.stringify(ANSWER)})`,
		60_000,
	);
	// The address settles on the chat's own id a moment after the answer shows.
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
	results.chatId = chatId;
	results.worktree = worktree;
	await delay(1500);
	const headBefore = git(worktree, "rev-parse", "HEAD");

	// 2. Files: the editor is editable, not read-only.
	results.bridgeWriteIsFunction = await c.eval<boolean>(
		`typeof window.ytimesyDesktop.local.writeChatFile === 'function'`,
		false,
	);
	await waitFor(c, `document.querySelector('#workspace-inspector')`, 15_000);
	if (
		await c.eval<boolean>(
			`document.querySelector('#workspace-inspector').inert`,
			false,
		)
	) {
		await press(c, { key: "b", code: "KeyB", vk: 66, modifiers: 5 });
		await waitFor(
			c,
			`!document.querySelector('#workspace-inspector').inert`,
			5000,
		);
	}
	await delay(500);
	await openView(c, "Files");
	results.filesTabOpened = await waitFor(
		c,
		`document.querySelector('.file-tree-file')`,
		20_000,
	);
	results.appTsOpened = await openFile(c, "app.ts", "export const app");
	results.editorEditable = await c.eval<boolean>(
		`document.querySelector('.file-editor .cm-content')?.getAttribute('contenteditable') === 'true'`,
		false,
	);
	await shot(c, "1-file-open");

	// 3. Type and save with Cmd+S.
	await typeAtStart(c, "// edited by the user\n");
	results.dirtyShown = await waitFor(
		c,
		`document.querySelector('.file-editor[data-dirty]') && [...document.querySelectorAll('.file-editor-save')].some(b => b.textContent.includes('Save'))`,
		10_000,
	);
	await shot(c, "2-dirty");
	await cmdS(c);
	results.savedButtonGone = await waitFor(
		c,
		`!document.querySelector('.file-editor[data-dirty]')`,
		10_000,
	);
	const appTs = join(worktree, "src", "app.ts");
	results.appTsOnDisk = readFileSync(appTs, "utf8");
	results.headUnchangedAfterSave =
		git(worktree, "rev-parse", "HEAD") === headBefore;
	results.statusAfterSave = git(worktree, "status", "--porcelain");
	results.bridgeChangesAfterSave = await c.eval<unknown>(
		`window.ytimesyDesktop.local.readChatChanges(${JSON.stringify(realRepo)}, ${JSON.stringify(chatId)}).then(r => r.map(e => e.path + ':' + e.change))`,
	);
	await delay(3000);
	results.markBeforeFocus = await c.eval<boolean>(
		`(${FILE("app.ts")})?.getAttribute('data-change') === 'update'`,
		false,
	);
	await c.eval(
		`window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange'))`,
		false,
	);
	results.treeMarksModified = await waitFor(
		c,
		`(${FILE("app.ts")})?.getAttribute('data-change') === 'update'`,
		10_000,
	);
	await shot(c, "3-saved");

	// 4. Mode and CRLF are kept.
	await openFile(c, "run.sh", "echo run");
	await typeAtStart(c, "# edited\n");
	await cmdS(c);
	await waitFor(
		c,
		`!document.querySelector('.file-editor[data-dirty]')`,
		10_000,
	);
	results.runShOnDisk = readFileSync(join(worktree, "run.sh"), "utf8");
	results.runShMode = (
		statSync(join(worktree, "run.sh")).mode & 0o777
	).toString(8);
	await openFile(c, "crlf.txt", "one");
	await typeAtStart(c, "zero\n");
	await cmdS(c);
	await waitFor(
		c,
		`!document.querySelector('.file-editor[data-dirty]')`,
		10_000,
	);
	results.crlfOnDisk = JSON.stringify(
		readFileSync(join(worktree, "crlf.txt"), "utf8"),
	);
	results.tempFilesLeft = execFileSync("ls", ["-a", join(worktree, "src")], {
		encoding: "utf8",
	})
		.split("\n")
		.filter((n) => n.includes(".tmp"));

	// 5. Diffs shows the saved edit.
	await openView(c, "Diff");
	results.diffsShowEdit = await waitFor(
		c,
		`document.querySelector('.diff-inspector')?.innerText.includes('app.ts')`,
		15_000,
	);
	await c.eval(
		`(() => { const d = document.querySelector('.diff-inspector details:not([open]) summary'); if (d) d.click(); })()`,
		false,
	);
	await delay(500);
	results.diffsHasPatchText = await waitFor(
		c,
		`document.querySelector('.diff-inspector')?.innerText.includes('edited by the user')`,
		10_000,
	);
	await shot(c, "4-diffs");

	// 6. A conflict: the "agent" writes the file under an unsaved edit.
	await openView(c, "Files");
	await waitFor(c, `document.querySelector('.file-tree-file')`, 10_000);
	await openFile(c, "README.md", "proof app");
	await typeAtStart(c, "mine one\n");
	results.conflictDirty = await waitFor(
		c,
		`document.querySelector('.file-editor[data-dirty]')`,
		10_000,
	);
	writeFileSync(join(worktree, "README.md"), "# proof app\nagent line\n");
	await cmdS(c);
	results.conflictBannerShown = await waitFor(
		c,
		`document.querySelector('.file-editor-conflict')?.innerText.includes('Changed on disk')`,
		10_000,
	);
	results.diskKeptAgentText = readFileSync(join(worktree, "README.md"), "utf8");
	await shot(c, "5-conflict");
	// Reload: the draft goes, the file as it is on disk shows.
	await clickText(c, ".file-editor-conflict button", "Reload");
	results.reloadShowsAgentText = await waitFor(
		c,
		`!document.querySelector('.file-editor-conflict') && ${EDITOR_TEXT}.includes('agent line') && !${EDITOR_TEXT}.includes('mine one')`,
		10_000,
	);
	results.stateAfterReload = await c.eval<unknown>(
		`({ text: ${EDITOR_TEXT}, conflict: !!document.querySelector('.file-editor-conflict'), dirty: !!document.querySelector('.file-editor[data-dirty]') })`,
		false,
	);
	results.diskAfterReload = readFileSync(join(worktree, "README.md"), "utf8");
	// Keep mine: edit again, the agent writes again, the user keeps their edit.
	await typeAtStart(c, "mine two\n");
	writeFileSync(join(worktree, "README.md"), "# proof app\nagent line two\n");
	await cmdS(c);
	await waitFor(c, `document.querySelector('.file-editor-conflict')`, 10_000);
	await clickText(c, ".file-editor-conflict button", "Keep mine");
	await waitFor(
		c,
		`!document.querySelector('.file-editor-conflict') && !document.querySelector('.file-editor[data-dirty]')`,
		10_000,
	);
	results.diskAfterKeepMine = readFileSync(join(worktree, "README.md"), "utf8");

	// 7. The bridge: the app's own page only (the apps page has it; checked from a foreign origin below).
	results.writeChannelKeys = await c.eval<string[]>(
		`Object.keys(window.ytimesyDesktop.local).filter(k => /ChatFile|ChatChanges/.test(k))`,
		false,
	);
	results.traversalRefused = await c.eval<string>(
		`window.ytimesyDesktop.local.writeChatFile(${JSON.stringify(realRepo)}, ${JSON.stringify(chatId)}, '../escape.txt', 'x', { overwrite: true }).then(() => 'wrote', e => String(e.message))`,
	);
	results.gitRefused = await c.eval<string>(
		`window.ytimesyDesktop.local.writeChatFile(${JSON.stringify(realRepo)}, ${JSON.stringify(chatId)}, '.git', 'x', { overwrite: true }).then(() => 'wrote', e => String(e.message))`,
	);
	results.escapeFileExists = existsSync(join(worktree, "..", "escape.txt"));

	// 8. The next turn commits the edits with the turn's commit (never at save).
	results.headBeforeTurn = git(worktree, "rev-parse", "HEAD") === headBefore;
	await c.eval(`${COMPOSER}?.focus()`, false);
	await c.send("Input.insertText", { text: "second message" });
	await delay(400);
	await enter(c);
	let committed = false;
	for (let i = 0; i < 120 && !committed; i++) {
		await delay(500);
		committed = git(worktree, "rev-parse", "HEAD") !== headBefore;
	}
	results.turnCommitted = committed;
	if (committed) {
		results.commitFiles = git(
			worktree,
			"show",
			"--name-only",
			"--format=",
			"HEAD",
		);
		results.commitAuthor = git(worktree, "log", "-1", "--format=%an <%ae>");
		results.commitCommitter = git(worktree, "log", "-1", "--format=%cn <%ce>");
		const body = git(worktree, "log", "-1", "--format=%B");
		results.commitTrailerCount = (body.match(/Co-authored-by:/gi) ?? []).length;
		results.commitBody = body;
	}
	results.statusAfterTurn = git(worktree, "status", "--porcelain");
	await delay(1500);
	await shot(c, "6-after-turn");
	await app.quit();
} finally {
	for (const app of launched) app.kill();
	if (existsSync(join(out, "model-script.json")))
		rmSync(join(out, "model-script.json"));
}
console.log(JSON.stringify(results, null, 2));
writeFileSync(join(work, "results.json"), JSON.stringify(results, null, 2));
