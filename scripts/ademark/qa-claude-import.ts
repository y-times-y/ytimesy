// QA matrix row 5: REAL Claude Code session files (the largest one on this computer, a 19 MB one and
// a small one) imported into a hidden app and continued: import time, list, open, scroll back, and a
// message on the SCRIPTED model (no real turns). A turn that still shows 'Starting…' or 'Working on
// it…' after 60 s is a FAIL. The files are copied to a throwaway folder with their cwd rewritten to a
// scratch repository, so nothing of the owner's real repositories is touched; the copies are deleted
// at the end.
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/qa-claude-import.ts --out <dir> [--port 19770] [--files a.jsonl,b.jsonl,c.jsonl]
//
// Needs stack.ts running in the same --out. Page screenshots only (CDP).
import {
	copyFileSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
	assistantTexts,
	chooseScripted,
	finish,
	makeEnv,
	makeRepo,
	openApp,
	pageText,
	pairProfile,
	paneState,
	sendText,
	shot,
	waitFor,
} from "./qa-lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "19770" },
		files: { type: "string" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const env = makeEnv(out, "qa-import", Number(values.port));
env.scripted = true;
const repo = join(env.work, "code", "import-app");
const fixtureHome = join(env.work, "fixture-home");
const results: Record<string, unknown> = {};
const overall = setTimeout(() => {
	results.timedOut = true;
	cleanup();
	finish(env, results, "import", 2);
}, 580_000);
overall.unref?.();
const cleanup = () => rmSync(fixtureHome, { recursive: true, force: true });
process.on("unhandledRejection", (error) => {
	results.crash = String(error).slice(0, 300);
	cleanup();
	finish(env, results, "import", 1);
});
const HELLO = `[...document.querySelectorAll('[data-role=assistant]')].some(e => /Hello there, friend/.test(e.innerText))`;

/** The owner's real session files, biggest first. */
function pickFiles(): string[] {
	if (values.files) return String(values.files).split(",");
	const root = join(homedir(), ".claude", "projects");
	const all: { path: string; size: number }[] = [];
	for (const dir of readdirSync(root))
		for (const f of readdirSync(join(root, dir)))
			if (f.endsWith(".jsonl")) {
				const path = join(root, dir, f);
				all.push({ path, size: statSync(path).size });
			}
	all.sort((a, b) => b.size - a.size);
	const small = all.find((f) => f.size > 500_000 && f.size < 1_200_000);
	const mid = all.find((f) => f.size > 10_000_000 && f.size < 40_000_000);
	return [all[0]?.path, mid?.path, small?.path].filter(Boolean) as string[];
}

try {
	makeRepo(env, repo);
	mkdirSync(fixtureHome, { recursive: true });
	const encoded = repo.replace(/[/. ]/g, "-");
	const projectDir = join(fixtureHome, ".claude", "projects", encoded);
	mkdirSync(projectDir, { recursive: true });
	const copies: { id: string; mb: number }[] = [];
	for (const path of pickFiles()) {
		const text = readFileSync(path, "utf8");
		const cwds = new Set<string>();
		for (const m of text.slice(0, 2_000_000).matchAll(/"cwd":"([^"]+)"/g))
			cwds.add(m[1] as string);
		let rewritten = text;
		for (const cwd of cwds) rewritten = rewritten.split(cwd).join(repo);
		const id = (path.split("/").pop() ?? "").replace(".jsonl", "");
		writeFileSync(join(projectDir, `${id}.jsonl`), rewritten);
		copies.push({ id: id.slice(0, 8), mb: Math.round(text.length / 1e6) });
	}
	results.files = copies;
	env.sessionsHome = fixtureHome;
	await pairProfile(env, [repo]);
	const c = await openApp(env);
	const t0 = Date.now();
	await c.eval(`window.ytimesyDesktop.local.agentSessions.importStart()`);
	let imported = 0;
	for (;;) {
		const st = await c.eval<{
			phase: string;
			imported: number;
			loading: number;
		}>(`window.ytimesyDesktop.local.agentSessions.importStatus()`);
		imported = st.imported;
		if (
			st.phase !== "running" &&
			st.imported >= copies.length &&
			st.loading === 0
		)
			break;
		if (Date.now() - t0 > 240_000) throw new Error("import too slow");
		await delay(800);
	}
	results.importSeconds = Math.round((Date.now() - t0) / 1000);
	results.imported = imported;
	const list = await c.eval<{ id: string; title: string }[]>(
		`window.ytimesyDesktop.chats.list().then(r => r.chats.map(x => ({ id: x.id, title: String(x.title || '').slice(0, 60) })))`,
	);
	results.listed = list;
	const rows: Record<string, unknown>[] = [];
	for (const chat of list.slice(0, 3)) {
		const row: Record<string, unknown> = {
			id: chat.id.slice(0, 8),
			title: chat.title,
		};
		const tOpen = Date.now();
		// Opened the way a person does: the sidebar row (not a typed address).
		await c.eval(
			`(() => { const li = document.querySelector('li.sidebar-chat-row[data-chat-id="${chat.id}"]'); li?.scrollIntoView(); li?.querySelector('button.sidebar-chat')?.click(); })()`,
			false,
		);
		row.titleShown = await waitFor(
			c,
			`document.querySelector('.session-title-copy')`,
			60_000,
		);
		row.openMs = Date.now() - tOpen;
		await delay(2500);
		row.pane = await paneState(c);
		row.history = await c.eval<{
			users: number;
			assistants: number;
			scrollHeight: number;
		}>(
			`(() => { const s = [...document.querySelectorAll('.welcome-panel *')].filter(e => { const o = getComputedStyle(e).overflowY; return (o === 'auto' || o === 'scroll') && e.scrollHeight > e.clientHeight + 50; }).sort((a, b) => b.scrollHeight - a.scrollHeight)[0]; return { users: document.querySelectorAll('[data-role=user]').length, assistants: document.querySelectorAll('[data-role=assistant]').length, scrollHeight: s ? s.scrollHeight : 0 }; })()`,
			false,
		);
		// scroll back to the start of the transcript
		const before = (row.history as { users: number }).users;
		await c.eval(
			`(() => { const s = [...document.querySelectorAll('.welcome-panel *')].filter(e => { const o = getComputedStyle(e).overflowY; return (o === 'auto' || o === 'scroll') && e.scrollHeight > e.clientHeight + 50; }).sort((a, b) => b.scrollHeight - a.scrollHeight)[0]; if (s) s.scrollTop = 0; })()`,
			false,
		);
		await delay(2500);
		row.scrolledToTop = await c.eval<boolean>(
			`(() => { const s = [...document.querySelectorAll('.welcome-panel *')].filter(e => { const o = getComputedStyle(e).overflowY; return (o === 'auto' || o === 'scroll') && e.scrollHeight > e.clientHeight + 50; }).sort((a, b) => b.scrollHeight - a.scrollHeight)[0]; return s ? s.scrollTop < 50 : false; })()`,
			false,
		);
		row.usersAfterScroll = await c.eval<number>(
			`document.querySelectorAll('[data-role=user]').length`,
			false,
		);
		void before;
		await shot(c, env.shots, `5-open-${chat.id.slice(0, 6)}`);
		// the sidebar row: laptop icon, model chip, no terminal icon
		row.sidebarRow = await c.eval<Record<string, unknown>>(
			`(() => { const li = document.querySelector('li.sidebar-chat-row[data-chat-id="${chat.id}"]'); if (!li) return { found: false }; return { found: true, laptop: Boolean(li.querySelector('[data-meta=computer]')), model: li.querySelector('[data-meta=model]')?.getAttribute('title') || null, terminal: Boolean(li.querySelector('[data-meta=source]')) }; })()`,
			false,
		);
		// a reload (or the app restarted) while this chat is open: it must still be this chat
		const addressBefore = await c.eval<string>("location.pathname", false);
		await c.send("Page.reload", {});
		await delay(1500);
		await waitFor(c, `document.querySelector('textarea')`, 60_000);
		await delay(3500);
		row.reload = {
			address: addressBefore,
			sameAddress:
				(await c.eval<string>("location.pathname", false)) === addressBefore,
			pane: await paneState(c),
			newChatComposer: await c.eval<boolean>(
				`Boolean(document.querySelector('textarea[placeholder^="What would you like"]'))`,
				false,
			),
		};
		await shot(c, env.shots, `5-reloaded-${chat.id.slice(0, 6)}`);
		// continue it on the scripted model
		await c.eval(`window.scrollTo(0,0)`, false);
		row.model = await chooseScripted(c);
		const tSend = Date.now();
		row.sent = await sendText(c, "continue this one please", true);
		row.answered = await waitFor(c, HELLO, 90_000);
		row.answerMs = Date.now() - tSend;
		row.chatsAfterSend = await c.eval<number>(
			"window.ytimesyDesktop.chats.list().then((r) => r.chats.length)",
		);
		row.titleAfterSend = await c.eval<string>(
			`(document.querySelector('.session-title-copy')?.textContent || '').slice(0, 50)`,
			false,
		);
		row.historyKept = await c.eval<boolean>(
			`document.querySelectorAll('[data-role=user]').length > 1`,
			false,
		);
		// the hang check: a spinner line that is still there 60 s after the send
		await delay(1500);
		const text = await pageText(c);
		row.hangLines = ["Starting…", "Working on it…"].filter((s) =>
			text.includes(s),
		);
		row.assistantsNow = (await assistantTexts(c)).length;
		row.paneAfter = await paneState(c);
		await shot(c, env.shots, `5-continued-${chat.id.slice(0, 6)}`);
		rows.push(row);
	}
	results.rows = rows;
	cleanup();
	finish(env, results, "import", 0);
} catch (error) {
	results.error = String(error).slice(0, 500);
	cleanup();
	finish(env, results, "import", 1);
}
void copyFileSync;
