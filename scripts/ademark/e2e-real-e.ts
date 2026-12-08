// Phase E of the real-model proof: a bulk-imported coding agent session becomes
// a regular chat on this computer. Real model (Codex plan, a handful of short
// prompts), hidden Electron, CDP page screenshots only.
//
//   --phase continue   bulk import the fixture session, open it, add the folder
//                      if asked, ask about something only the imported history
//                      holds, send a second message that edits a file, reload
//                      the window and check the whole thread renders
//   --phase move       run Move to cloud on that chat up to the flip and check
//                      the cloud copy holds the whole history
//
//   node --import tsx scripts/ademark/e2e-real-e.ts --out <dir> [--port 19470] --phase continue
//
// Needs stack.ts and e2e-real-app.ts (with --sessions-home and --add-folder
// pointing at the fixtures of e2e-real-fixtures.ts) running in the same --out.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import {
	attachTo,
	bodyText,
	COMPOSER,
	enter,
	nowMs,
	shot,
	waitFor,
} from "./e2e-real-lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "19470" },
		phase: { type: "string", default: "continue" },
		model: { type: "string", default: "GPT-6 Luna" },
		chat: { type: "string" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const phase = values.phase as string;
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	databaseUrl: string;
};
const folder = join(out, "fix", "code", "imp");
const shots = join(out, `shots-e-${phase}`);
execFileSync("mkdir", ["-p", shots]);
const c = await attachTo(Number(values.port));
const db = new pg.Client({ connectionString: stack.databaseUrl });
await db.connect();
const resultsFile = join(out, `results-e-${phase}.json`);
const r: Record<string, unknown> = {};
const save = () => writeFileSync(resultsFile, JSON.stringify(r, null, 2));
const git = (cwd: string, ...a: string[]) =>
	execFileSync("git", a, { cwd, encoding: "utf8" }).trim();

const chatState = (id: string) =>
	c
		.eval<string>(
			`window.ytimesyDesktop.chats.list().then(r => (r.chats || []).find(x => x.id === ${JSON.stringify(id)})?.state ?? 'none')`,
		)
		.catch(() => "error");
const assistantTexts = () =>
	c.eval<string[]>(
		`[...document.querySelectorAll('[data-role=assistant]')].map(e=>e.textContent.trim())`,
		false,
	);
const threadText = async () =>
	(await bodyText(c)).split("Session").slice(1).join("Session");

async function openFromSidebar(id: string) {
	await waitFor(
		c,
		`document.querySelector('li[data-chat-id^="${id.slice(0, 8)}"] button.sidebar-chat')`,
		30_000,
	);
	await c.eval(
		`document.querySelector('li[data-chat-id^="${id.slice(0, 8)}"] button.sidebar-chat').click()`,
		false,
	);
	await waitFor(c, COMPOSER, 30_000);
	await delay(1500);
}

async function pickModel() {
	await c.eval(
		`document.querySelector('#session-harness-select')?.click()`,
		false,
	);
	await waitFor(
		c,
		`document.querySelector('[data-local-source] [data-model-option]')`,
		10_000,
	);
	await c.eval(
		`[...document.querySelectorAll('[data-local-source] [data-model-option]')].find(o=>o.textContent.includes(${JSON.stringify(values.model)}))?.click()`,
		false,
	);
	await delay(800);
}

async function typeAndSend(message: string) {
	for (let attempt = 0; attempt < 6; attempt++) {
		await waitFor(c, COMPOSER, 15_000);
		await c.eval(`${COMPOSER}.focus()`, false);
		await c.eval(`${COMPOSER}.select()`, false);
		await c.send("Input.insertText", { text: message });
		await delay(300);
		if ((await c.eval<string>(`${COMPOSER}.value`, false)) !== message)
			continue;
		await enter(c);
		return;
	}
	throw new Error("could not type the message");
}

/** Sends and waits for a new answer and an idle chat; returns the last answer. */
async function sendAndSettle(
	id: string,
	message: string,
	label: string,
	maxMs = 150_000,
) {
	const before = (await assistantTexts()).length;
	const t0 = nowMs();
	await typeAndSend(message);
	let answered = false;
	const end = nowMs() + maxMs;
	while (nowMs() < end) {
		const n = (await assistantTexts()).length;
		if (n > before && (await chatState(id)) === "idle") {
			answered = true;
			break;
		}
		await delay(300);
	}
	const texts = await assistantTexts();
	const text = await threadText();
	r[label] = {
		answered,
		ms: Math.round(nowMs() - t0),
		lastAnswer: texts.at(-1)?.slice(0, 600),
		errorShown: /API connection|could not be continued|not available/i.test(
			text,
		),
	};
	save();
	return texts.at(-1) ?? "";
}

const rowSql = `select execution_place, content_home, device_id::text, project_id::text, working_branch, selected_branch,
	(select count(*)::int from agent_session_item i where i.session_id=s.id) as items from agent_session s where id=$1`;

if (phase === "continue") {
	// First-run privacy card of a fresh profile: answered once (it must not come back after a reload).
	r.privacyCardAtStart = await c.eval<boolean>(
		`(() => { const b = [...document.querySelectorAll('[role=dialog] button')].find(e => e.textContent.trim() === 'Continue'); b?.click(); return Boolean(b) })()`,
		false,
	);
	await delay(1500);
	await c
		.eval(`window.ytimesyDesktop.local.agentSessions.importStart()`)
		.catch(() => undefined);
	for (let i = 0; i < 120; i++) {
		const st = await c.eval<{ state?: string }>(
			`window.ytimesyDesktop.local.agentSessions.importStatus()`,
		);
		if (st.state !== "running" && i > 2) break;
		await delay(500);
	}
	const list = await c.eval<{ id: string; title?: string }[]>(
		`window.ytimesyDesktop.chats.list().then(x => x.chats.map(k => ({id: k.id, title: k.title})))`,
	);
	const imported = list.find((x) => /config\.js/.test(x.title ?? ""));
	if (!imported) throw new Error(`no imported chat in ${JSON.stringify(list)}`);
	const id = imported.id;
	r.chatId = id;
	r.serverRowBeforeFirstSend = (await db.query(rowSql, [id])).rows[0] ?? null;
	await openFromSidebar(id);
	r.openedText = (await threadText()).slice(0, 400);
	await shot(c, join(shots, "0-imported-opened.png"));
	if (
		await c.eval<boolean>(
			`Boolean(document.querySelector('[data-kind=add-folder-to-continue]'))`,
			false,
		)
	) {
		r.askedForFolder = true;
		await c.eval(
			`document.querySelector('[data-kind=add-folder-to-continue] button').click()`,
			false,
		);
		r.folderAdded = await waitFor(
			c,
			`!document.querySelector('[data-kind=add-folder-to-continue]')`,
			20_000,
		);
	}
	await pickModel();
	// Something only the imported history holds: the command the old session ran.
	const first = await sendAndSettle(
		id,
		"Looking at this conversation so far, which shell command did the assistant run earlier? Quote it exactly, nothing else.",
		"m1",
	);
	r.m1KnowsHistory = /env \| grep TOKEN/.test(first);
	await shot(c, join(shots, "1-first-answer.png"));
	r.rowAfterFirstSend = (await db.query(rowSql, [id])).rows[0] ?? null;
	save();
	await sendAndSettle(
		id,
		"Create a file named notes-e2e.txt in this folder containing the single word proof, then reply done.",
		"m2",
	);
	await shot(c, join(shots, "2-second-answer.png"));
	r.rowAfterSecondSend = (await db.query(rowSql, [id])).rows[0] ?? null;
	r.sidebarGroups = await c.eval<string[]>(
		`[...document.querySelectorAll('[data-section=imported] .sidebar-chat-title')].map(e=>e.textContent)`,
		false,
	);
	r.sidebarHasChatInProject = await c.eval<boolean>(
		`Boolean(document.querySelector('li[data-chat-id^="${id.slice(0, 8)}"]:not([data-section=imported] *)'))`,
		false,
	);
	save();

	// A full reload of the window: the whole thread, no blank page, no dialog.
	await c.send("Page.reload", { ignoreCache: false });
	const t0 = nowMs();
	await waitFor(c, `document.querySelector('.session-timeline')`, 30_000);
	await delay(4000);
	const after = await threadText();
	r.reload = {
		url: await c.eval<string>("location.pathname", false),
		timelineRows: await c.eval<number>(
			`document.querySelectorAll('.session-timeline > li').length`,
			false,
		),
		hasImportedHistory: after.includes("config.js sets port 3000"),
		hasFirstQuestion: after.includes(
			"which shell command did the assistant run",
		),
		hasFirstAnswer: /env \| grep TOKEN/.test(after),
		hasSecondQuestion: after.includes("notes-e2e.txt"),
		hasSecondAnswer: /done/i.test(after),
		dialogs: await c.eval<string[]>(
			`[...document.querySelectorAll('[role=dialog],[role=alertdialog]')].map(e=>e.textContent.trim().slice(0,120))`,
			false,
		),
		msToThread: Math.round(nowMs() - t0),
	};
	await shot(c, join(shots, "3-after-reload.png"));
	save();

	// Where the agent's file went.
	r.worktrees = git(folder, "worktree", "list").split("\n");
	r.branches = git(
		folder,
		"branch",
		"--list",
		"--format=%(refname:short)",
	).split("\n");
	r.folderStatus = git(folder, "status", "--short");
	const wt = (r.worktrees as string[])
		.map((l) => l.split(/\s+/)[0] ?? "")
		.find((p) => p && p !== folder);
	r.chatWorktree = wt ?? null;
	if (wt) {
		r.chatWorktreeBranch = git(wt, "rev-parse", "--abbrev-ref", "HEAD");
		r.chatWorktreeFiles = git(wt, "ls-files", "--others", "--exclude-standard");
		r.chatWorktreeLog = git(wt, "log", "--oneline", "-3");
	}
	save();
}

if (phase === "move") {
	const id = values.chat;
	if (!id) throw new Error("--chat <id> is required for --phase move");
	r.chatId = id;
	await openFromSidebar(id);
	const planText = await sendAndSettle(
		id,
		"Please move this chat to the cloud. Show me the plan first (files, secret names, repository) and wait for my answer.",
		"plan",
	);
	r.planShown = planText;
	await shot(c, join(shots, "0-plan.png"));
	await sendAndSettle(
		id,
		"Yes, go ahead and move it exactly as planned.",
		"move",
		240_000,
	);
	await delay(3000);
	await shot(c, join(shots, "1-after-move.png"));
	r.rowAfterMove = (await db.query(rowSql, [id])).rows[0] ?? null;
	const items = (
		await db.query(
			`select to_jsonb(i)::text t from agent_session_item i where session_id=$1`,
			[id],
		)
	).rows.map((x) => x.t as string);
	r.serverItems = items.length;
	r.cloudCopyHolds = {
		importedHistory: items.some((t) => t.includes("config.js sets port 3000")),
		importedCommand: items.some((t) => t.includes("env | grep TOKEN")),
		firstQuestion: items.some((t) =>
			t.includes("which shell command did the assistant run"),
		),
		secondQuestion: items.some((t) => t.includes("notes-e2e.txt")),
	};
	r.sidebarSubtitle = await c.eval<string[]>(
		`[...document.querySelectorAll('li[data-chat-id^="${id.slice(0, 8)}"]')].map(e=>e.textContent.trim().slice(0,160))`,
		false,
	);
	save();
}

console.log(JSON.stringify(r, null, 2));
await db.end();
process.exit(0);
