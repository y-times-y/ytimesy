// Phase C of the real-model proof: Move to cloud with the real model (Codex plan).
//   --mode local   the chat of phase A (a normal local chat), repo fix/code/app
//   --mode import  a fixture Claude Code session bulk-imported, repo fix/code/imp
// Plants FAKEMARKER keys (user message, tool output, .env) and scans afterwards
// which reach the server, the remote and the logs. Prints markers only as counts.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import {
	COMPOSER,
	attachTo,
	enter,
	nowMs,
	shot,
	waitFor,
} from "./e2e-real-lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "19450" },
		mode: { type: "string", default: "local" },
		chat: { type: "string" },
	},
});
const out = resolve(values.out as string);
const mode = values.mode as string;
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	databaseUrl: string;
};
const repoName = mode === "local" ? "app" : "imp";
const repo = join(out, "fix", "code", repoName);
const bare = join(out, "fix", "remotes", `${repoName}.git`);
const shots = join(out, `shots-c-${mode}`);
execFileSync("mkdir", ["-p", shots]);
const c = await attachTo(Number(values.port));
const db = new pg.Client({ connectionString: stack.databaseUrl });
await db.connect();
const r: Record<string, unknown> = {};
const save = () =>
	writeFileSync(
		join(out, `results-c-${mode}.json`),
		JSON.stringify(r, null, 2),
	);
const git = (cwd: string, ...a: string[]) =>
	execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
const chatText = () => c.eval<string>("document.body.innerText", false);
const chatState = (id: string) =>
	c
		.eval<string>(
			`window.ytimesyDesktop.chats.list().then(r => (r.chats || []).find(x => x.id === ${JSON.stringify(id)})?.state ?? 'none')`,
		)
		.catch(() => "error");

let chatId = values.chat ?? "";
// ---- the chat -------------------------------------------------------------------
if (mode === "import") {
	const t = nowMs();
	await c
		.eval(`window.ytimesyDesktop.local.agentSessions.importStart()`)
		.catch(() => undefined);
	let status: unknown = null;
	for (let i = 0; i < 120; i++) {
		status = await c.eval(
			`window.ytimesyDesktop.local.agentSessions.importStatus()`,
		);
		if ((status as { state?: string }).state !== "running") {
			if (i > 2) break;
		}
		await delay(500);
	}
	r.importStatus = status;
	r.importMs = Math.round(nowMs() - t);
	const chats = await c.eval<{ id: string; title?: string; state?: string }[]>(
		`window.ytimesyDesktop.chats.list().then(x => x.chats.map(k => ({id: k.id, title: k.title, state: k.state, folder: k.folder, complete: k.complete})))`,
	);
	r.chatsAfterImport = chats;
	save();
}
async function open(id: string) {
	if (mode === "import") {
		// A full page load of an imported chat's URL showed another chat (finding in
		// the doc); the sidebar row is how a person opens it.
		await c.eval(
			`document.querySelector('li[data-chat-id^="${id.slice(0, 8)}"] button.sidebar-chat').click()`,
			false,
		);
		await waitFor(
			c,
			`document.body.innerText.includes('Imported from')`,
			30_000,
		);
		await waitFor(c, COMPOSER, 30_000);
		await c.eval(
			`[...document.querySelectorAll('[role=radio]')].find(e=>e.textContent.includes('This computer'))?.click()`,
			false,
		);
		await delay(1200);
		await c.eval(
			`document.querySelector('#session-harness-select')?.click()`,
			false,
		);
		await delay(600);
		await c.eval(
			`document.querySelector('button[aria-label="Codex"]')?.click()`,
			false,
		);
		await waitFor(c, `document.querySelector('[data-model-option]')`, 10_000);
		await c.eval(
			`[...document.querySelectorAll('[data-model-option]')].find(o=>o.textContent.includes('GPT-6 Luna'))?.click()`,
			false,
		);
		await delay(800);
		return;
	}
	await c.send("Page.navigate", { url: `${stack.origin}/thread/${id}` });
	await waitFor(c, COMPOSER, 30_000);
}
async function sendAndWait(message: string, label: string, maxMs = 150_000) {
	await waitFor(c, COMPOSER, 20_000);
	await c.eval(`${COMPOSER}.focus()`, false);
	await c.eval(`${COMPOSER}.select()`, false);
	await c.send("Input.insertText", { text: message });
	await delay(300);
	const t0 = nowMs();
	const beforeAssist = await c.eval<number>(
		`document.querySelectorAll('[data-role=assistant]').length`,
		false,
	);
	await enter(c);
	let firstMs: number | null = null;
	let doneMs: number | null = null;
	const end = nowMs() + maxMs;
	while (nowMs() < end) {
		const n = await c.eval<number>(
			`document.querySelectorAll('[data-role=assistant]').length`,
			false,
		);
		if (firstMs === null && n > beforeAssist)
			firstMs = Math.round(nowMs() - t0);
		if (firstMs !== null && (await chatState(chatId)) === "idle") {
			doneMs = Math.round(nowMs() - t0);
			break;
		}
		await delay(100);
	}
	const texts = await c.eval<string[]>(
		`[...document.querySelectorAll('[data-role=assistant]')].map(e=>e.textContent.trim())`,
		false,
	);
	r[label] = {
		firstTextMs: firstMs,
		doneMs,
		lastAssistant: texts.at(-1)?.slice(0, 900),
	};
	save();
	return texts.at(-1) ?? "";
}

if (mode === "import") {
	const list = (r.chatsAfterImport as { id: string }[]) ?? [];
	chatId =
		(list as { id: string; title?: string }[]).find((x) =>
			/config\.js/.test(x.title ?? ""),
		)?.id ??
		list[0]?.id ??
		"";
}
r.chatId = chatId;
await open(chatId);
await shot(c, join(shots, "0-opened.png"));
r.openedText = (await chatText()).split("Session").slice(-1)[0]?.slice(0, 600);

const PASTE =
	"Fake test value, not real: the database password is hunter2-FAKEMARKERPLAINPW. Reply with the single word noted.";
const TOOL =
	"Run `echo ghp_FAKEMARKERTOOLOUT0123456789abcdef` in the shell and reply with the single word done.";
if (mode === "local") {
	await sendAndWait(PASTE, "pasteTurn");
	await sendAndWait(TOOL, "toolTurn");
} else {
	await sendAndWait(
		"Thanks. In one short sentence, what did the config file say about the port?",
		"followUpOnImported",
	);
}
await shot(c, join(shots, "1-before-move.png"));
const rowSql = `select execution_place, content_home, device_id::text, project_id::text, working_branch, selected_branch,
	(select count(*)::int from agent_session_item i where i.session_id=s.id) as items from agent_session s where id=$1`;
r.rowBefore = (await db.query(rowSql, [chatId])).rows[0];

// ---- the move, by asking the agent ---------------------------------------------------
const planText = await sendAndWait(
	"Please move this chat to the cloud. Show me the plan first (files, secret names, repository) and wait for my answer.",
	"planTurn",
);
await shot(c, join(shots, "2-plan.png"));
r.planShown = planText;
r.pushedBeforeApproval = git(
	bare,
	"branch",
	"--list",
	"--format=%(refname:short)",
).split("\n");
save();
await sendAndWait(
	"Yes, go ahead and move it exactly as planned: include the untracked data files from the plan and send the secret names from the plan.",
	"moveTurn",
	240_000,
);
await delay(3000);
await shot(c, join(shots, "3-after-move.png"));
r.chatTextAfterMove = (await chatText())
	.split("Session")
	.slice(-1)[0]
	?.slice(0, 1500);
r.rowAfter = (await db.query(rowSql, [chatId])).rows[0];
r.remoteBranches = git(
	bare,
	"branch",
	"--list",
	"--format=%(refname:short)",
).split("\n");
const branch = r.remoteBranches
	? (r.remoteBranches as string[]).find((b) => b.startsWith("ytimesy/"))
	: undefined;
if (branch) {
	r.remoteFiles = git(bare, "ls-tree", "-r", "--name-only", branch).split("\n");
}
r.projectSecrets = (
	await db.query(
		`select name, kind from project_secret where project_id=$1 order by name`,
		[(r.rowAfter as { project_id: string } | undefined)?.project_id],
	)
).rows;
const listed = await c.eval<{ chats: { id: string; complete?: boolean }[] }>(
	`window.ytimesyDesktop.chats.list()`,
);
r.localCopy = listed.chats.find((x) => x.id === chatId);
save();

// ---- history on the server and the planted keys -------------------------------------------
const items = (
	await db
		.query(
			`select kind, left(coalesce(text, content::text, ''), 4000) as t from agent_session_item where session_id=$1 order by 1`,
			[chatId],
		)
		.catch(async () =>
			db.query(`select * from agent_session_item where session_id=$1`, [
				chatId,
			]),
		)
).rows;
r.serverItemCount = items.length;
const MARKS = [
	"FAKEMARKERUSERMSG",
	"FAKEMARKERPLAINPW",
	"FAKEMARKERTOOLOUT",
	"FAKEMARKERENVAPP",
	"FAKEMARKERPLAINENV",
	"FAKEMARKERENVFILE",
	"FAKEMARKERENVURLPW",
];
const tables = (
	await db.query(
		`select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE'`,
	)
).rows.map((x) => x.table_name as string);
const scan: Record<string, Record<string, number>> = {};
for (const t of tables)
	for (const m of MARKS) {
		const n = (
			await db.query(
				`select count(*)::int n from "${t}" x where x::text like $1`,
				[`%${m}%`],
			)
		).rows[0]?.n as number;
		if (n) {
			scan[t] ??= {};
			(scan[t] as Record<string, number>)[m] = n;
		}
	}
r.dbScanMarkerCountsByTable = scan;
const redactedInItems = (
	await db.query(
		`select count(*)::int n from agent_session_item where session_id=$1 and (to_jsonb(agent_session_item))::text like '%[redacted]%'`,
		[chatId],
	)
).rows[0]?.n;
r.itemsWithRedactedMarkerForChat = redactedInItems;
const remoteAll = execFileSync("git", ["log", "--all", "-p", "--format=%H"], {
	cwd: bare,
	encoding: "utf8",
	maxBuffer: 50_000_000,
});
r.remoteRepoMarkers = Object.fromEntries(
	MARKS.map((m) => [m, remoteAll.includes(m)]),
);
const logs = ["worker.log", "stack.out"].map((f) =>
	existsSync(join(out, f)) ? readFileSync(join(out, f), "utf8") : "",
);
r.logMarkers = Object.fromEntries(
	MARKS.map((m) => [m, logs.some((l) => l.includes(m))]),
);
save();

// ---- the cloud follow-up ---------------------------------------------------------------------
const t0 = nowMs();
await sendAndWait(
	"Reply with the single word cloudfollow.",
	"followUpAfterMove",
	25_000,
);
r.followUpWaitedMs = Math.round(nowMs() - t0);
r.turnsAfter = (
	await db.query(
		`select state, executor, run_attempts, to_char(created_at,'HH24:MI:SS') c from api_turn where session_id=$1 order by created_at desc limit 3`,
		[chatId],
	)
).rows;
r.rowFinal = (await db.query(rowSql, [chatId])).rows[0];
r.finalText = (await chatText()).split("Session").slice(-1)[0]?.slice(-900);
await shot(c, join(shots, "4-followup.png"));
save();
console.log(JSON.stringify(r, null, 2));
await db.end();
process.exit(0);
