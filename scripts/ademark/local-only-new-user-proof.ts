// What a BRAND-NEW desktop account sees on the current build (hidden window, throwaway profile,
// ports and database; never your real data):
//
//   node --import tsx scripts/ademark/stack.ts --out <dir> --port 8881 --fresh-user [--local-only]
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/local-only-new-user-proof.ts --out <dir> --label on|off [--port 9888]
//
// The stack makes a user with nothing: no project, no workspace, no chat, no GitHub, no agent login.
// The app is started WITHOUT any rollout variable of its own (no YTIMESY_LOCAL_FIRST/LOCAL_ONLY):
// what it does is what the server's answer says (askServerFlags). With --label on (stack run with
// --local-only: the production target is `*` for both) the proof checks:
//   1. first run: pairing, the store opens; what the sidebar and composer show before any project;
//   2. "Open a folder" (the folder dialog is answered by the dev hook YTIMESY_DEV_ADD_FOLDER) makes a
//      project in the app's own store with a computer Super agent; the server has no project row;
//   3. a first message (scripted model) is answered under that Super agent's project; no server record
//      of its text anywhere in the database (every table is searched for the marker text);
//   4. no cloud Super agent row at any point;
//   5. a repository (cloud) project added server-side the way the stack's seed does: the cloud Super
//      agent appears for that project only, next to the computer one.
// With --label off (stack WITHOUT --local-only) steps 1-4 are recorded the same way as a control.
// Page screenshots only (CDP), saved under <out>/shots-<label>/. Every app started is killed at the end.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import { Cdp, type Launched, launch, pageTarget } from "./lib";
import { startScriptedModel } from "./scripted-model";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		label: { type: "string", default: "on" },
		port: { type: "string", default: "9888" },
		profileRoot: { type: "string" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const label = values.label ?? "on";
const port = Number(values.port);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	cookie: string;
	userId: string;
	databaseUrl: string;
};
const work = join(values.profileRoot ?? out, `new-user-${label}`);
const home = join(work, "home");
const shop = join(work, "code", "shop-app");
const profile = join(work, "profile");
const shots = join(out, `shots-${label}`);
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"], textarea[placeholder^="Message"], textarea')`;
const MARKER = "NEWUSERPROOF-7731";
const results: Record<string, unknown> = { label, userId: stack.userId };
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
		for (const app of launched) app.kill();
		process.exit(1);
	});

rmSync(work, { recursive: true, force: true });
rmSync(shots, { recursive: true, force: true });
for (const dir of [shop, home, shots]) mkdirSync(dir, { recursive: true });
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
const git = (...args: string[]) =>
	execFileSync("git", args, { cwd: shop, env: gitEnv, encoding: "utf8" });
git("init", "--quiet", "-b", "main");
writeFileSync(join(shop, "README.md"), "# shop app\n");
git("add", ".");
git("commit", "--quiet", "-m", "first");

const model = await startScriptedModel({});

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
async function press(c: Cdp, o: { key: string; code: string; vk: number }) {
	for (const type of ["rawKeyDown", "keyUp"])
		await c.send("Input.dispatchKeyEvent", {
			type,
			key: o.key,
			code: o.code,
			windowsVirtualKeyCode: o.vk,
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
		// The sidebar is shown for the picture (it is collapsed in a narrow window).
		await c
			.eval(
				`(() => { if (!document.querySelector('.sidebar-y2-row, .sidebar-section-add')) document.querySelector('button[aria-label*="idebar"]')?.click(); })()`,
				false,
			)
			.catch(() => undefined);
		await delay(400);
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
	return c;
}
const start = () => {
	const app = launch({
		profile,
		origin: stack.origin,
		port,
		home,
		modelUrl: model.url,
		// No YTIMESY_LOCAL_FIRST / YTIMESY_LOCAL_ONLY: only the server's answer decides.
		extraEnv: {
			YTIMESY_DEV_ADD_FOLDER: shop,
			YTIMESY_DEV_AUTO_RECOVERY_FILE: join(work, "recovery.txt"),
			YTIMESY_DEV_AUTO_CONFIRM: "1",
			YTIMESY_DEV_HIDE_WINDOW: "1",
		},
	});
	launched.push(app);
	return app;
};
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
		} catch (error) {
			results.lastSqlError = String(error).slice(0, 300);
			await delay(500);
		} finally {
			await client.end().catch(() => undefined);
		}
	}
	return [] as Record<string, unknown>[];
};
/** What the server holds for this user: projects, chats, and the marker text anywhere. */
async function serverState() {
	const projects = await sql(
		"select id, kind, full_name, y_enabled from project where user_id=$1",
		[stack.userId],
	);
	const sessions = await sql(
		"select id, chat_role, execution_place, device_id, title from agent_session where user_id=$1",
		[stack.userId],
	);
	const tables = await sql(
		"select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE'",
	);
	const hits: string[] = [];
	for (const { table_name } of tables) {
		const rows = await sql(
			`select count(*)::int as n from "${String(table_name)}" t where to_jsonb(t)::text like $1`,
			[`%${MARKER}%`],
		);
		if (Number(rows[0]?.n ?? 0) > 0) hits.push(String(table_name));
	}
	return {
		projects,
		sessions,
		tablesScanned: tables.length,
		tablesWithMarkerText: hits,
	};
}
const bridge = <T>(c: Cdp, expression: string) =>
	c.eval<T>(`window.ytimesyDesktop.chats.${expression}`);
/** The sidebar as a person sees it: its text, and each Super agent row with its place icon. */
const sidebar = (c: Cdp) =>
	c.eval<{ text: string; y2Rows: unknown[]; adds: number }>(
		`(() => {
			const side = document.querySelector('aside, nav, [class*=sidebar]') || document.body;
			return {
				text: side.innerText.slice(0, 1500),
				adds: document.querySelectorAll('.sidebar-section-add').length,
				y2Rows: [...document.querySelectorAll('.sidebar-y2-row')].map(r => ({
					chatId: r.getAttribute('data-chat-id'),
					projectId: r.getAttribute('data-project-id'),
					text: r.textContent,
					place: r.querySelector('[data-meta]')?.getAttribute('data-meta') ?? null,
				})),
			};
		})()`,
		false,
	);
const pageText = (c: Cdp) =>
	c.eval<string>(`document.body.innerText.slice(0, 2500)`, false);

try {
	// ---- 1. first run: sign in (cookie), pair, store ---------------------------------------------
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
	await delay(2500);
	results.firstScreenText = await pageText(c);
	await shot(c, "1a-first-screen");
	const sawContinue = await waitFor(
		c,
		`document.body.innerText.includes('Continue')`,
		60_000,
	);
	results.continueScreen = sawContinue;
	if (sawContinue) {
		results.continueScreenText = await pageText(c);
		await shot(c, "1b-pairing-screen");
		await c
			.eval(
				`(() => { const b=[...document.querySelectorAll('button')].find(e=>e.textContent.trim()==='Continue'); if (b) b.click(); })()`,
				false,
			)
			.catch(() => undefined);
	}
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
	// Reload so the page runs with the pairing and the rollouts the server answered.
	await c.send("Page.navigate", { url: stack.origin });
	await waitFor(c, COMPOSER, 60_000);
	results.storeOpen = await (async () => {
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
	})();
	results.chatsState = await c
		.eval(`window.ytimesyDesktop.chats.state()`)
		.catch((e) => String(e));
	results.localStatus = await c
		.eval(`window.ytimesyDesktop.local.status()`)
		.catch((e) => String(e));
	await delay(4000);
	results.noProject = {
		sidebar: await sidebar(c),
		pageText: await pageText(c),
		path: await c.eval<string>("location.pathname", false),
		chatsListed: await c.eval(
			`window.ytimesyDesktop.chats.list().then(l => (l.chats||[]).map(x => ({id:x.id, role:x.role ?? null, title:x.title, projectId:x.projectId ?? null})))`,
		),
		projects: await bridge(c, "projects()"),
	};
	await shot(c, "1c-before-any-project");
	results.serverBefore = await serverState();

	// ---- 2. open a folder as a project ----------------------------------------------------------------
	await waitFor(c, `document.querySelector('.sidebar-section-add')`, 20_000);
	results.addButtonShown = Boolean(
		await c.eval(`document.querySelector('.sidebar-section-add')`, false),
	);
	await c.eval(
		`document.querySelector('.sidebar-section-add')?.click()`,
		false,
	);
	results.projectPickerShown = await waitFor(
		c,
		`document.querySelector('[aria-label="Project"]')`,
		15_000,
	);
	await c.eval(
		`document.querySelector('[aria-label="Project"]')?.click()`,
		false,
	);
	results.openFolderShown = await waitFor(
		c,
		`document.querySelector('.open-folder')`,
		15_000,
	);
	await shot(c, "2a-project-picker");
	await c.eval(`document.querySelector('.open-folder')?.click()`, false);
	let project: { id: string; name: string; y2ChatId?: string } | undefined;
	for (let i = 0; i < 60 && !project; i++) {
		const list = await bridge<{
			projects: { id: string; name: string; y2ChatId?: string }[];
		}>(c, "projects()").catch(() => ({ projects: [] }));
		project = list.projects[0];
		if (!project) await delay(500);
	}
	results.localProject = project ?? null;
	await delay(3000);
	await shot(c, "2b-folder-opened");
	results.afterFolder = {
		sidebar: await sidebar(c),
		chats: await c.eval(
			`window.ytimesyDesktop.chats.list().then(l => (l.chats||[]).map(x => ({id:x.id, role:x.role ?? null, deviceId:x.deviceId ?? null, projectId:x.projectId ?? null, title:x.title})))`,
		),
	};
	results.serverAfterFolder = await serverState();

	// ---- 3. a tiny chat in that project ---------------------------------------------------------------
	const whereItRuns = await waitFor(
		c,
		`document.querySelector('[data-kind=where-it-runs] button')`,
		5000,
	);
	results.whereItRunsPickerShown = whereItRuns;
	if (whereItRuns) {
		await c.eval(
			`document.querySelector('[data-kind=where-it-runs] button').click()`,
			false,
		);
		await waitFor(
			c,
			`[...document.querySelectorAll('[role=option]')].some(e=>e.textContent.includes('This computer'))`,
			8000,
		);
		results.whereOptions = await c.eval(
			`[...document.querySelectorAll('[role=option]')].map(e=>e.textContent)`,
			false,
		);
		await shot(c, "3a-where-it-runs");
		await c.eval(
			`(() => { const o = [...document.querySelectorAll('[role=option]')].find(e=>e.textContent.includes('This computer')); if (o) o.click(); })()`,
			false,
		);
	}
	if (
		await waitFor(c, `document.querySelector('#session-harness-select')`, 8000)
	) {
		await c.eval(
			`document.querySelector('#session-harness-select')?.click()`,
			false,
		);
		await waitFor(
			c,
			`document.querySelector('[data-local-source] [data-model-option]')`,
			8000,
		);
		results.modelOptionTitles = await c.eval(
			`[...document.querySelectorAll('[data-local-source] [data-model-option]')].map(e => e.title)`,
			false,
		);
		// The first option that is not the Claude Code (plan) route: the key route the scripted model answers.
		await c.eval(
			`(() => { const all = [...document.querySelectorAll('[data-local-source] [data-model-option]')]; (all.find(e => !/claude code|plan|subscription/i.test(e.title)) ?? all[0])?.click(); })()`,
			false,
		);
		await delay(500);
		await press(c, { key: "Escape", code: "Escape", vk: 27 });
	}
	// What a new user hits through the page: the picker lists only Claude Code login models, and with
	// no Claude Code login the turn ends with the CLI's own message (a screenshot of that state).
	results.firstSent = await sendText(c, `${MARKER} ui attempt`);
	await waitFor(c, `location.pathname.includes('/thread/')`, 30_000);
	await delay(8000);
	results.uiAttemptText = await pageText(c);
	await shot(c, "3b-ui-send-no-login");
	// The scripted-model turn goes through the page's own bridge send (as the other proofs do).
	const chatId = crypto.randomUUID();
	results.chatId = chatId;
	results.bridgeSend = await c.eval(
		`window.ytimesyDesktop.chats.send(${JSON.stringify({
			chatId,
			newChat: { projectId: project?.id, folder: shop },
			text: `${MARKER} hello`,
			modelId: "local/anthropic/claude-sonnet-5-5",
			clientTurnId: crypto.randomUUID(),
			messageId: crypto.randomUUID(),
		})})`,
	);
	results.answered = await (async () => {
		for (let i = 0; i < 120; i++) {
			const state = await c
				.eval<string>(
					`window.ytimesyDesktop.chats.list().then(r => r.chats.find(x => x.id === ${JSON.stringify(chatId)})?.state ?? 'none')`,
				)
				.catch(() => "none");
			if (state === "idle") return true;
			await delay(500);
		}
		return false;
	})();
	results.chatItems = await c.eval(
		`window.ytimesyDesktop.chats.page({chatId: ${JSON.stringify(chatId)}}).then(p => p.local ? p.items.slice(-4).map(i => i.kind + ': ' + String(i.message ?? i.text ?? '').slice(0, 60)) : p)`,
	);
	await c.send("Page.navigate", { url: stack.origin });
	await waitFor(c, COMPOSER, 60_000);
	await delay(4000);
	await shot(c, "3c-chat-answered");
	results.chatEntry = await c.eval(
		`window.ytimesyDesktop.chats.list().then(l => { const e = (l.chats||[]).find(x => x.id === ${JSON.stringify(chatId)}); return e ? { role: e.role ?? null, deviceId: e.deviceId ?? null, projectId: e.projectId ?? null, folder: e.folder ?? null, title: e.title } : null; })`,
	);
	results.afterChat = { sidebar: await sidebar(c) };
	results.serverAfterChat = await serverState();
	results.y2RowsAfterChat = (await sidebar(c)).y2Rows;
	results.cloudSuperAgentRowsLocalPhase = (
		(await sidebar(c)).y2Rows as { place: string | null }[]
	).filter((r) => r.place === "machine").length;

	// ---- 5. a repository (cloud) project, server-side ------------------------------------------------
	if (label === "on") {
		const projectId = crypto.randomUUID();
		await sql(
			`insert into project(id,user_id,repository_id,installation_id,full_name,branch,name,y_enabled)
			 values($1,$2,9000000001,2002,'y-times-y/cloud-repo','main','cloud-repo',true)`,
			[projectId, stack.userId],
		);
		const workspaceId = crypto.randomUUID();
		await sql(
			`insert into workspace(id,user_id,project_id,status) values($1,$2,$3,'ready')`,
			[workspaceId, stack.userId, projectId],
		);
		// No Super agent row is inserted: the server makes the cloud one for a Y-enabled project (recorded below).
		results.cloudProject = { projectId, workspaceId };
		await c.send("Page.navigate", { url: stack.origin });
		await waitFor(c, COMPOSER, 60_000);
		await delay(6000);
		results.afterCloudProject = await sidebar(c);
		await shot(c, "5a-with-cloud-project");
		results.cloudRowsNow = (
			(await sidebar(c)).y2Rows as {
				place: string | null;
				projectId: string | null;
				text: string;
			}[]
		).map((r) => ({ place: r.place, projectId: r.projectId, text: r.text }));
		results.serverAfterCloudProject = await serverState();
	}
	await app.quit();
} finally {
	clearTimeout(overall);
	for (const app of launched) app.kill();
	model.close?.();
	writeFileSync(join(shots, "report.json"), JSON.stringify(results, null, 2));
	console.log(JSON.stringify(results, null, 2));
}
