// The real desktop app, Move to cloud on a chat whose recorded folder this computer did not pick
// (hidden window, throwaway profile and database, scripted model; page screenshots only):
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/folder-recover-proof.ts --out <dir> [--port 48730]
//
// Needs stack.ts running in the same --out. Chats A, B and C are made with the folder picked, then the
// app is stopped and its saved folders are edited, and each chat's Cloud option is clicked:
//   A  the chat's folder is not in the saved folders -> a plain line and "Choose folder", no raw error;
//      a wrong repository is refused (nothing allowed); the right repository is verified, allowed,
//      and the move goes on by itself;
//   B  the saved folder is a symlink to the chat's folder -> the move just works;
//   C  the saved folder is the same folder under /private (macOS /var link) -> the move just works.
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import pg from "pg";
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
	databaseUrl: string;
};
const port = Number(values.port);
// Under the system temp folder on purpose: on macOS it is /var/..., a link to /private/var/...
const work = mkdtempSync(join(tmpdir(), "folder-recover-"));
const home = join(work, "home");
const repo = join(work, "code", "app");
const wrongRepo = join(work, "code", "other");
const link = join(work, "code", "app-link");
const bare = join(work, "remote.git");
const profile = join(work, "profile");
const pickFile = join(work, "pick-folder.txt");
const shots = join(out, "shots-folder");
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"]')`;
const results: Record<string, unknown> = {};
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

mkdirSync(shots, { recursive: true });
mkdirSync(repo, { recursive: true });
mkdirSync(wrongRepo, { recursive: true });
mkdirSync(bare, { recursive: true });
mkdirSync(home, { recursive: true });
writeFileSync(join(home, ".gitconfig"), "");
git(bare, "init", "--quiet", "--bare", "-b", "main");
git(repo, "init", "--quiet", "-b", "main");
writeFileSync(join(repo, "README.md"), "# proof app\n");
git(repo, "add", ".");
git(repo, "commit", "--quiet", "-m", "first");
git(repo, "remote", "add", "origin", "https://github.com/acme/app.git");
git(repo, "config", `url.${bare}.insteadOf`, "https://github.com/acme/app.git");
git(repo, "push", "--quiet", "origin", "main");
git(wrongRepo, "init", "--quiet", "-b", "main");
writeFileSync(join(wrongRepo, "README.md"), "# another project\n");
git(wrongRepo, "add", ".");
git(wrongRepo, "commit", "--quiet", "-m", "other");
git(wrongRepo, "remote", "add", "origin", "https://github.com/acme/other.git");
symlinkSync(repo, link);
writeFileSync(join(out, "model-delay-ms"), "0");
if (existsSync(join(out, "model-script.json")))
	rmSync(join(out, "model-script.json"));
const privateSpelling = repo.startsWith("/var/") ? `/private${repo}` : null;
results.work = work;
results.repoSpelling = repo;
results.privateSpelling = privateSpelling;
results.realRepo = realpathSync(repo);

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
async function waitIdle(c: Cdp, chatId: string) {
	for (let i = 0; i < 1200; i++) {
		const state = await c
			.eval<string>(
				`window.ytimesyDesktop.chats.list().then(r => (r.chats || []).find(x => x.id === ${JSON.stringify(chatId)})?.state ?? 'none')`,
			)
			.catch(() => "error");
		if (state === "idle") return;
		await delay(50);
	}
}
async function shot(c: Cdp, name: string) {
	const { data } = await c.send<{ data: string }>("Page.captureScreenshot", {
		format: "png",
	});
	writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
}

const db = new pg.Client({ connectionString: stack.databaseUrl });
await db.connect();
const chatRow = async (id: string) =>
	(
		await db.query(
			`select execution_place, content_home, device_id::text, device_folder, project_id::text, working_branch from agent_session where id=$1`,
			[id],
		)
	).rows[0];
const bareBranches = () =>
	git(bare, "branch", "--list", "--format=%(refname:short)").split("\n");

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
			YTIMESY_DEV_PICK_FOLDER_FILE: pickFile,
		},
	});
	launched.push(app);
	return app;
};
const storeFile = join(profile, "local-chats.json");
function setSavedFolders(folders: string[]) {
	const saved = JSON.parse(readFileSync(storeFile, "utf8"));
	saved.folders = folders;
	delete saved.folderAliases;
	writeFileSync(storeFile, JSON.stringify(saved), { mode: 0o600 });
}
const savedFolders = () =>
	(JSON.parse(readFileSync(storeFile, "utf8")).folders ?? []) as string[];

async function newChat(c: Cdp, text: string) {
	// A fresh start page, so the text never lands in the previous chat's composer.
	await c.send("Page.navigate", { url: stack.origin });
	await waitFor(
		c,
		`document.querySelector('textarea[placeholder^="What would you like"]')`,
		60_000,
	);
	await delay(1500);
	await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
	await waitFor(c, `document.querySelector('[data-kind=where-it-runs]')`);
	await chooseLocal(c);
	await c.eval(`${COMPOSER}.focus()`, false);
	await c.send("Input.insertText", { text });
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
	await waitFor(c, `location.href.includes('/thread/')`, 60_000);
	await delay(500);
	const url = await c.eval<string>("location.href", false);
	const chatId = url.split("/thread/")[1]?.split(/[?#]/)[0] ?? "";
	await waitIdle(c, chatId);
	return chatId;
}
async function openChat(c: Cdp, chatId: string) {
	await c.send("Page.navigate", { url: `${stack.origin}/thread/${chatId}` });
	await waitFor(c, COMPOSER, 60_000);
	await waitFor(
		c,
		`document.querySelector('[data-kind=chat-place] [role=radio]')`,
		60_000,
	);
}
const pageText = (c: Cdp) => c.eval<string>(`document.body.innerText`, false);
const toggle = (c: Cdp) =>
	c.eval<string>(
		`document.querySelector('[data-kind=chat-place]')?.innerText ?? 'none'`,
		false,
	);
async function clickCloud(c: Cdp) {
	const disabled = await c.eval<string>(
		`document.querySelector('[data-kind=chat-place] [role=radio]:not([data-active=true])')?.getAttribute('title') ?? ''`,
		false,
	);
	await c.eval(
		`(() => { const radios=[...document.querySelectorAll('[data-kind=chat-place] [role=radio]')]; radios.find(r=>r.textContent.includes('Cloud'))?.click(); })()`,
		false,
	);
	return disabled;
}
const rawLeak = (text: string) =>
	/Error invoking remote method|ytimesy:local-/.test(text);

try {
	// ---- profile: pair and key; then three chats with the folder picked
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
		setSavedFolders([repo]);
	}
	const chats: Record<string, string> = {};
	{
		const app = start();
		const c = await attach(port);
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
		for (const name of ["A", "B", "C"]) {
			chats[name] = await newChat(c, `proof hello ${name}`);
			await delay(1000);
		}
		results.chats = chats;
		results.chatARow = await chatRow(chats.A as string);
		results.chatFolderRecorded = (
			await chatRow(chats.A as string)
		)?.device_folder;
		// The chat's project needs its GitHub repository for the Cloud option.
		await db
			.query(`update project set full_name = 'acme/app' where id = $1`, [
				(await chatRow(chats.A as string))?.project_id,
			])
			.catch((error: Error) => {
				results.projectUpdateNote = error.message;
			});
		await app.quit();
	}

	// ---- chat B: the saved folder is a symlink to the chat's folder
	{
		setSavedFolders([link]);
		const app = start();
		const c = await attach(port);
		await waitFor(c, COMPOSER, 60_000);
		await delay(2500);
		await openChat(c, chats.B as string);
		results.B_toggleBefore = await toggle(c);
		results.B_savedFolders = savedFolders();
		results.B_cloudDisabledReason = await clickCloud(c);
		await waitFor(
			c,
			`document.querySelector('[data-kind=chat-place] [role=radio][data-active=true]')?.textContent?.includes('Cloud')`,
			60_000,
		);
		await delay(1500);
		await shot(c, "B-symlink-moved");
		results.B_toggleAfter = (await toggle(c)).replace(/\s+/g, " ");
		results.B_rawErrorShown = rawLeak(await pageText(c));
		results.B_row = await chatRow(chats.B as string);
		await app.quit();
	}

	// ---- chat C: the saved folder is the same folder as /private/var/...
	if (privateSpelling) {
		setSavedFolders([privateSpelling]);
		const app = start();
		const c = await attach(port);
		await waitFor(c, COMPOSER, 60_000);
		await delay(2500);
		await openChat(c, chats.C as string);
		results.C_savedFolders = savedFolders();
		await clickCloud(c);
		await waitFor(
			c,
			`document.querySelector('[data-kind=chat-place] [role=radio][data-active=true]')?.textContent?.includes('Cloud')`,
			60_000,
		);
		await delay(1500);
		await shot(c, "C-private-var-moved");
		results.C_toggleAfter = await toggle(c);
		results.C_rawErrorShown = rawLeak(await pageText(c));
		results.C_row = await chatRow(chats.C as string);
		await app.quit();
	}

	// ---- chat A: the chat's folder is not in the saved folders at all
	{
		setSavedFolders([join(work, "elsewhere")]);
		writeFileSync(pickFile, "");
		const app = start();
		const c = await attach(port);
		await waitFor(c, COMPOSER, 60_000);
		await delay(2500);
		await openChat(c, chats.A as string);
		results.A_savedFoldersBefore = savedFolders();
		results.A_toggleBefore = await toggle(c);
		await clickCloud(c);
		const shown = await waitFor(
			c,
			`document.querySelector('[data-kind=chat-place-error-action]')`,
			30_000,
		);
		results.A_choosePromptShown = shown;
		await delay(500);
		const text = await pageText(c);
		results.A_pageText = (await toggle(c)).replace(/\s+/g, " ");
		results.A_rawErrorShown = rawLeak(text);
		await shot(c, "A1-not-set-up");
		results.A_rowBefore = await chatRow(chats.A as string);

		// A wrong repository is refused and allows nothing.
		writeFileSync(pickFile, `${wrongRepo}\n`);
		await c.eval(
			`document.querySelector('[data-kind=chat-place-error-action]').click()`,
			false,
		);
		await waitFor(c, `document.body.innerText.includes('acme/other')`, 20_000);
		await delay(500);
		results.A_wrongRepoMessage = (await toggle(c)).replace(/\s+/g, " ");
		results.A_wrongRepoSavedFolders = savedFolders();
		results.A_wrongRepoRawError = rawLeak(await pageText(c));
		await shot(c, "A2-wrong-repository-refused");

		// The right repository is verified, allowed, and the move goes on by itself.
		writeFileSync(pickFile, `${link}\n`);
		await c.eval(
			`(() => { const b=document.querySelector('[data-kind=chat-place-error-action]'); if (b) b.click(); })()`,
			false,
		);
		const moved = await waitFor(
			c,
			`document.querySelector('[data-kind=chat-place] [role=radio][data-active=true]')?.textContent?.includes('Cloud')`,
			60_000,
		);
		results.A_movedAfterChoosing = moved;
		await delay(1500);
		await shot(c, "A3-moved-after-choosing");
		results.A_toggleAfter = (await toggle(c)).replace(/\s+/g, " ");
		results.A_savedFoldersAfter = savedFolders();
		results.A_rawErrorAfter = rawLeak(await pageText(c));
		results.A_row = await chatRow(chats.A as string);
		await app.quit();
	}
	const branches = bareBranches();
	results.branchesOnRemote = branches;
	results.pushedBranchPerChat = Object.fromEntries(
		Object.entries(chats).map(([name, id]) => [
			name,
			branches.includes(`ytimesy/local-${id.slice(0, 8)}`),
		]),
	);
} finally {
	await db.end().catch(() => undefined);
	for (const app of launched) app.kill();
}
console.log(JSON.stringify(results, null, 2));
writeFileSync(
	join(out, "folder-recover-results.json"),
	JSON.stringify(results, null, 2),
);
