// Phase A of the real-model proof (docs/research/e2e-real-2026-12-06.md): a new
// chat on this computer, three real messages on the Codex plan, timed, read back
// from the page's DOM, the worktree and the database.
//
//   node --import tsx scripts/ademark/e2e-real-a.ts --out <dir> [--port 19450]
//
// Needs stack.ts and e2e-real-app.ts running in the same --out.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import {
	COMPOSER,
	attachTo,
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
		port: { type: "string", default: "19450" },
		model: { type: "string", default: "GPT-6 Luna" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	databaseUrl: string;
};
const repo = join(out, "fix", "code", "app");
const shots = join(out, "shots-a");
execFileSync("mkdir", ["-p", shots]);
const results: Record<string, unknown> = {};
const c = await attachTo(Number(values.port));
const db = new pg.Client({ connectionString: stack.databaseUrl });
await db.connect();

/** Page state at one instant: what the DOM shows of the thread. */
const probe = (cdp: Cdp) =>
	cdp.eval<{
		users: number;
		works: number;
		assistantText: number;
		assistantTexts: string[];
		worked: boolean;
		working: boolean;
	}>(
		`(() => {
			const a = [...document.querySelectorAll('[data-role=assistant]')];
			const t = document.body.innerText;
			return {
				users: document.querySelectorAll('[data-role=user]').length,
				works: document.querySelectorAll('[data-kind=work]').length,
				assistantText: a.reduce((n, e) => n + (e.textContent||'').trim().length, 0),
				assistantTexts: a.map(e => (e.textContent||'').trim()),
				worked: /Worked for/.test(t),
				working: !!document.querySelector('[data-kind=work][data-status=running], [aria-label="Stop"], button[aria-label*="Stop"]'),
			};
		})()`,
		false,
	);
const chatState = (id: string) =>
	c
		.eval<string>(
			`window.ytimesyDesktop.chats.list().then(r => (r.chats || []).find(x => x.id === ${JSON.stringify(id)})?.state ?? 'none')`,
		)
		.catch(() => "error");

async function sendText(message: string) {
	for (let attempt = 0; attempt < 6; attempt++) {
		await waitFor(c, COMPOSER, 15_000);
		await c.eval(`${COMPOSER}.focus()`, false);
		await c.eval(`${COMPOSER}.select()`, false);
		await c.send("Input.insertText", { text: message });
		await delay(300);
		if ((await c.eval<string>(`${COMPOSER}.value`, false)) !== message)
			continue;
		const t = nowMs();
		await enter(c);
		return t;
	}
	throw new Error("could not type the message");
}

/** Watches until the chat is idle again; records first work row, first answer text and done. */
async function watchTurn(
	label: string,
	chatId: string,
	t0: number,
	baseline: { works: number; assistantText: number },
	opts: { maxMs?: number } = {},
) {
	const marks: Record<string, number | null> = {
		firstWorkMs: null,
		firstAnswerTextMs: null,
		doneMs: null,
		stateIdleMs: null,
	};
	const end = nowMs() + (opts.maxMs ?? 180_000);
	let lastState = "";
	while (nowMs() < end) {
		const p = await probe(c).catch(() => null);
		const t = nowMs() - t0;
		if (p) {
			if (marks.firstWorkMs === null && p.works > baseline.works)
				marks.firstWorkMs = Math.round(t);
			if (
				marks.firstAnswerTextMs === null &&
				p.assistantText > baseline.assistantText
			)
				marks.firstAnswerTextMs = Math.round(t);
		}
		lastState = await chatState(chatId);
		if (
			marks.firstAnswerTextMs !== null &&
			lastState === "idle" &&
			marks.doneMs === null
		) {
			marks.doneMs = Math.round(t);
			break;
		}
		await delay(40);
	}
	results[label] = { ...marks, lastState };
	writeFileSync(join(out, "results-a.json"), JSON.stringify(results, null, 2));
	return marks;
}

// ---- new chat on this computer ----------------------------------------------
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
results.folderShown = await c.eval<string>(
	`document.querySelector('[data-kind=local-folder]').textContent`,
	false,
);
await press(c, { key: "Escape", code: "Escape", vk: 27 });
await shot(c, join(shots, "0-new-chat-local.png"));

// ---- message 1: shell + file ---------------------------------------------------
const M1 =
	"Run `sleep 14 && echo e2e-shell-ok` in the shell, then create a file hello-e2e.txt containing exactly: hello from e2e. Then reply with one short sentence.";
const M2 =
	"Also create second-e2e.txt containing exactly: second file. Reply with one short sentence.";
const M3 =
	"Without running any tool, say in one sentence which two files you created in this chat.";
const base0 = { works: 0, assistantText: 0 };
const t1 = await sendText(M1);
let chatId = "";
for (let i = 0; i < 200 && !chatId; i++) {
	const href = await c.eval<string>("location.pathname", false);
	chatId = href.split("/thread/")[1]?.split(/[?#]/)[0] ?? "";
	if (!chatId) await delay(50);
}
results.chatId = chatId;
results.m1UserShownMs = (await waitFor(
	c,
	`document.body.innerText.includes('sleep 14')`,
	10_000,
))
	? Math.round(nowMs() - t1)
	: null;

// Message 2 while message 1's turn is working (after its shell command started).
const m2Gate = { sentWhileWorking: false };
const w1 = (async () => {
	const marks = await watchTurn("m1", chatId, t1, base0, { maxMs: 240_000 });
	return marks;
})();
await waitFor(
	c,
	`document.querySelectorAll('[data-kind=work]').length > 0`,
	90_000,
);
await delay(2500);
m2Gate.sentWhileWorking = (await chatState(chatId)) !== "idle";
results.m2StateBeforeSend = await chatState(chatId);
const probeBeforeM2 = await probe(c);
const t2 = await sendText(M2);
results.m2UserShownMs = (await waitFor(
	c,
	`document.body.innerText.includes('second-e2e.txt containing')`,
	15_000,
))
	? Math.round(nowMs() - t2)
	: null;
await shot(c, join(shots, "1-m2-sent-while-working.png"));
await w1;
results.m2 = { ...m2Gate, probeBeforeM2Works: probeBeforeM2.works };

// Wait for everything to settle (m2 may run as its own turn).
const settleEnd = nowMs() + 240_000;
let settled = false;
let sawSecondFile = false;
while (nowMs() < settleEnd) {
	const state = await chatState(chatId);
	const p = await probe(c);
	sawSecondFile =
		/second-e2e\.txt/.test(
			await c.eval<string>("document.body.innerText", false),
		) && p.assistantTexts.length >= 2;
	if (state === "idle" && p.assistantTexts.length >= 2) {
		await delay(2500);
		if ((await chatState(chatId)) === "idle") {
			settled = true;
			break;
		}
	}
	await delay(500);
}
results.settledAfterM1M2 = settled;
results.m1m2AssistantTexts = (await probe(c)).assistantTexts;
await shot(c, join(shots, "2-after-m1-m2.png"));

// ---- message 3 after it finished: a plain text turn (first token) ---------------
const before3 = await probe(c);
const t3 = await sendText(M3);
await watchTurn(
	"m3",
	chatId,
	t3,
	{ works: before3.works, assistantText: before3.assistantText },
	{ maxMs: 120_000 },
);
const after3 = await probe(c);
results.m3AssistantTexts = after3.assistantTexts.slice(
	before3.assistantTexts.length,
);
await shot(c, join(shots, "3-after-m3.png"));

// ---- what is true on disk and in the database ---------------------------------------
const id8 = chatId.slice(0, 8);
const worktree = join(repo, "..", ".ytimesy-worktrees", `app-${id8}`);
results.worktreeExists = existsSync(worktree);
const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
if (existsSync(worktree)) {
	results.helloFile = existsSync(join(worktree, "hello-e2e.txt"))
		? readFileSync(join(worktree, "hello-e2e.txt"), "utf8")
		: null;
	results.secondFile = existsSync(join(worktree, "second-e2e.txt"))
		? readFileSync(join(worktree, "second-e2e.txt"), "utf8")
		: null;
	results.branch = git(worktree, "rev-parse", "--abbrev-ref", "HEAD");
	results.commits = git(
		worktree,
		"log",
		"--format=%h %an <%ae> | %cn | %s",
		"main..HEAD",
	).split("\n");
	results.filesInHead = git(
		worktree,
		"ls-tree",
		"-r",
		"--name-only",
		"HEAD",
	).split("\n");
}
results.mainCheckoutUntouched =
	!existsSync(join(repo, "hello-e2e.txt")) &&
	git(repo, "status", "--porcelain") === "" &&
	git(repo, "rev-parse", "--abbrev-ref", "HEAD") === "main";
results.repoBranches = git(
	repo,
	"branch",
	"--list",
	"--format=%(refname:short)",
).split("\n");
const row = (
	await db.query(
		`select execution_place, content_home, device_id::text, status, turn_status, working_branch,
		 (select count(*)::int from agent_session_item i where i.session_id=s.id) as items,
		 (select count(*)::int from api_turn t where t.session_id=s.id) as turns
		 from agent_session s where id=$1`,
		[chatId],
	)
).rows[0];
results.dbRow = row;
results.turnsInDb = (
	await db.query(
		`select state, executor, content_home, device_id::text from api_turn where session_id=$1 order by created_at`,
		[chatId],
	)
).rows;
results.domFinalTail = (await c.eval<string>("document.body.innerText", false))
	.split("Session")
	.slice(-1)[0]
	?.slice(0, 1800);
writeFileSync(join(out, "results-a.json"), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
await db.end();
c.close();
process.exit(0);
void sawSecondFile;
