// Phase D of the real-model proof (owner decision 2026-12-06: a person may put a
// key in their own prompt). Real model (Codex plan, a handful of short prompts),
// hidden Electron, CDP page screenshots only.
//
//   --mode keys    a key-like message in a chat on this computer sends like any
//                  message; nothing reaches the server; the composer clears;
//                  the move plan names keys in the history
//   --mode cloud   choosing Cloud with no cloud model says why, inline
//   --mode import  an imported chat defaults to This computer, asks for its
//                  folder inline, adds it, continues and is answered
//
//   node --import tsx scripts/ademark/e2e-real-d.ts --out <dir> [--port 19460] --mode keys
//
// Needs stack.ts and e2e-real-app.ts running in the same --out.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import {
	attachTo,
	bodyText,
	COMPOSER,
	clickText,
	enter,
	nowMs,
	press,
	shot,
	waitFor,
} from "./e2e-real-lib";
import type { Cdp } from "./lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "19460" },
		mode: { type: "string", default: "keys" },
		model: { type: "string", default: "GPT-6 Luna" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const mode = values.mode as string;
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	databaseUrl: string;
};
const shots = join(out, `shots-d-${mode}`);
execFileSync("mkdir", ["-p", shots]);
const c = await attachTo(Number(values.port));
const db = new pg.Client({ connectionString: stack.databaseUrl });
await db.connect();
const r: Record<string, unknown> = {};
const save = () =>
	writeFileSync(
		join(out, `results-d-${mode}.json`),
		JSON.stringify(r, null, 2),
	);

const chatState = (id: string) =>
	c
		.eval<string>(
			`window.ytimesyDesktop.chats.list().then(r => (r.chats || []).find(x => x.id === ${JSON.stringify(id)})?.state ?? 'none')`,
		)
		.catch(() => "error");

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

async function newLocalChat() {
	await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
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
	await clickText(
		c,
		"[data-local-source] [data-model-option]",
		values.model as string,
	);
	await waitFor(c, `document.querySelector('[data-kind=local-folder]')`);
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
}

/** Sends and waits until the chat is idle again; returns what the page showed. */
async function sendAndSettle(message: string, label: string, maxMs = 150_000) {
	const before = await c.eval<number>(
		`document.querySelectorAll('[data-role=assistant]').length`,
		false,
	);
	const t0 = nowMs();
	await typeAndSend(message);
	const composerAfter = await c
		.eval<string>(`${COMPOSER}?.value ?? ''`, false)
		.catch(() => "?");
	await delay(400);
	const composerAfter400 = await c
		.eval<string>(`${COMPOSER}?.value ?? ''`, false)
		.catch(() => "?");
	let answered = false;
	const end = nowMs() + maxMs;
	while (nowMs() < end) {
		const n = await c.eval<number>(
			`document.querySelectorAll('[data-role=assistant]').length`,
			false,
		);
		const id = (await c.eval<string>("location.pathname", false)).split(
			"/thread/",
		)[1];
		if (n > before && id && (await chatState(id)) === "idle") {
			answered = true;
			break;
		}
		await delay(300);
	}
	const text = await bodyText(c);
	const toast =
		/Send from that computer|not stored here|stay on its computer/.test(text);
	r[label] = {
		answered,
		ms: Math.round(nowMs() - t0),
		composerAfterSend: composerAfter,
		composerAfter400ms: composerAfter400,
		refusalShown: toast,
	};
	save();
	return { answered, text };
}

// First-run boxes (privacy, sessions detected) sit over the page: answer them.
for (const label of ["Continue", "Skip"]) {
	await clickText(c, "button", label).catch(() => false);
	await delay(400);
}

const MARKS = ["FAKEMARKERD1KEY", "FAKEMARKERD1PW", "FAKEMARKERD1ENV"];
const KEY_MESSAGE = `For this test only, the key is OPENAI_API_KEY=sk-proj-${MARKS[0]}0123456789abcdef and the token is ghp_${MARKS[1]}0123456789abcdefghijkl. Do not use them. Reply with the single word noted.`;

if (mode === "keys") {
	await newLocalChat();
	await shot(c, join(shots, "0-new-chat.png"));
	const turnsBefore = (await db.query(`select count(*)::int n from api_turn`))
		.rows[0].n as number;
	const secretsBefore = (
		await db.query(`select count(*)::int n from project_secret`)
	).rows[0].n as number;
	const sent = await sendAndSettle(KEY_MESSAGE, "keyMessage");
	await shot(c, join(shots, "1-after-key-message.png"));
	const chatId =
		(await c.eval<string>("location.pathname", false)).split("/thread/")[1] ??
		"";
	r.chatId = chatId;
	r.userBubbleShowsKeyAsTyped = sent.text.includes(
		`${MARKS[0]}0123456789abcdef`,
	);
	r.turnsAdded =
		((await db.query(`select count(*)::int n from api_turn`)).rows[0]
			.n as number) - turnsBefore;
	r.turnRow = (
		await db.query(
			`select state, executor from api_turn where session_id=$1 order by created_at`,
			[chatId],
		)
	).rows;
	r.chatRow = (
		await db.query(
			`select execution_place, content_home, (select count(*)::int from agent_session_item i where i.session_id=s.id) as server_items from agent_session s where id=$1`,
			[chatId],
		)
	).rows[0];
	r.projectSecretsAdded =
		((await db.query(`select count(*)::int n from project_secret`)).rows[0]
			.n as number) - secretsBefore;
	// A new chat after the send must not hold the sent text.
	await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
	await delay(1200);
	r.newChatComposerAfterSend = await c
		.eval<string>(`${COMPOSER}?.value ?? ''`, false)
		.catch(() => "?");
	await shot(c, join(shots, "2-next-new-chat.png"));
	// Back to the chat: the key stays as typed on this computer's page.
	await c.send("Page.navigate", {
		url: `${(JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as { origin: string }).origin}/thread/${chatId}`,
	});
	await waitFor(c, COMPOSER, 30_000);
	await delay(1500);
	r.reopenedShowsKeyAsTyped = (await bodyText(c)).includes(
		`${MARKS[0]}0123456789abcdef`,
	);
	// A second message in the same chat, plain, then the move plan.
	await sendAndSettle("Reply with the single word two.", "plainFollowUp");
	await sendAndSettle(
		"Please move this chat to the cloud. Show me the plan first and wait for my answer. Do not move yet.",
		"movePlan",
		180_000,
	);
	await shot(c, join(shots, "3-plan.png"));
	const text = await bodyText(c);
	r.planMentionsKeysLine = text.includes(
		"Messages contain what look like keys; they move with the history.",
	);
	r.planTail = text.slice(-1400);
	// The server never saw any marker: every table, the worker log, the edge log.
	const tables = (
		await db.query(
			`select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE'`,
		)
	).rows.map((x) => x.table_name as string);
	const scan: Record<string, number> = {};
	for (const t of tables)
		for (const m of MARKS) {
			const n = (
				await db.query(
					`select count(*)::int n from "${t}" x where x::text like $1`,
					[`%${m}%`],
				)
			).rows[0]?.n as number;
			if (n) scan[`${t}:${m}`] = n;
		}
	r.dbMarkerHits = scan;
	const logs = [
		"worker.log",
		"stack.out",
		"edge-log.jsonl",
		"edge-requests.jsonl",
	].map((f) =>
		existsSync(join(out, f)) ? readFileSync(join(out, f), "utf8") : "",
	);
	r.logMarkerHits = MARKS.filter((m) => logs.some((l) => l.includes(m)));
	r.refusalInWorkerLog = logs[0]?.includes(
		"device chat content is not stored here",
	);
	save();
}

if (mode === "cloud") {
	await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
	await waitFor(c, `document.querySelector('[data-kind=where-it-runs]')`);
	await newLocalChat();
	r.beforeChoice = await c.eval<string>(
		`document.querySelector('[data-kind=where-it-runs]')?.textContent`,
		false,
	);
	await c.eval(
		`document.querySelector('[data-kind=where-it-runs] button').click()`,
		false,
	);
	await waitFor(
		c,
		`[...document.querySelectorAll('[role=option]')].some(e=>e.textContent.includes('Cloud'))`,
	);
	await clickText(c, "[role=option]", "Cloud");
	await delay(1000);
	r.afterChoice = await c.eval<string>(
		`document.querySelector('[data-kind=where-it-runs]')?.textContent`,
		false,
	);
	r.alerts = await c.eval<string[]>(
		`[...document.querySelectorAll('[role=alert]')].map(e => e.textContent)`,
		false,
	);
	await shot(c, join(shots, "0-cloud-choice.png"));
	save();
}

if (mode === "import") {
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
	const list = await c.eval<{ id: string; title?: string; folder?: string }[]>(
		`window.ytimesyDesktop.chats.list().then(x => x.chats.map(k => ({id: k.id, title: k.title, folder: k.folder})))`,
	);
	const imported = list.find((x) => /config\.js/.test(x.title ?? ""));
	if (!imported) throw new Error(`no imported chat in ${JSON.stringify(list)}`);
	r.chatId = imported.id;
	r.foldersBefore = (
		await c.eval<{ folders: string[] }>(`window.ytimesyDesktop.local.status()`)
	).folders;
	await waitFor(
		c,
		`document.querySelector('li[data-chat-id^="${imported.id.slice(0, 8)}"] button.sidebar-chat')`,
		30_000,
	);
	await c.eval(
		`document.querySelector('li[data-chat-id^="${imported.id.slice(0, 8)}"] button.sidebar-chat').click()`,
		false,
	);
	await waitFor(c, `document.body.innerText.includes('Imported from')`, 30_000);
	await waitFor(c, COMPOSER, 30_000);
	await delay(1500);
	r.radios = await c.eval<string[]>(
		`[...document.querySelectorAll('[role=radio]')].map(e => e.textContent.trim() + ':' + e.getAttribute('aria-checked') + ':' + (e.getAttribute('aria-disabled')||''))`,
		false,
	);
	r.addFolderLine = await c.eval<boolean>(
		`Boolean(document.querySelector('[data-kind=add-folder-to-continue]'))`,
		false,
	);
	await shot(c, join(shots, "0-imported-opened.png"));
	// Sending before the folder is added is stopped with the same short line.
	// Add the folder through the existing folder flow, then continue.
	if (r.addFolderLine) {
		await c.eval(
			`document.querySelector('[data-kind=add-folder-to-continue] button').click()`,
			false,
		);
		r.folderLineGoneAfterAdd = await waitFor(
			c,
			`!document.querySelector('[data-kind=add-folder-to-continue]')`,
			20_000,
		);
		r.foldersAfter = (
			await c.eval<{ folders: string[] }>(
				`window.ytimesyDesktop.local.status()`,
			)
		).folders;
	}
	await shot(c, join(shots, "1-folder-added.png"));
	// Pick Codex GPT-6 Luna in the composer as the earlier import run did.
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
		`[...document.querySelectorAll('[data-local-source] [data-model-option]')].find(o=>o.textContent.includes('GPT-6 Luna'))?.click()`,
		false,
	);
	await delay(800);
	const sent = await sendAndSettle(
		"In one short sentence, what port does config.js use?",
		"followUpOnImported",
	);
	await shot(c, join(shots, "2-answered.png"));
	r.answeredText = sent.text.slice(-500);
	save();
}

console.log(JSON.stringify(r, null, 2));
await db.end();
process.exit(0);
void (null as unknown as Cdp);
