// QA matrix, rows 1, 3, 4, 8 (flag OFF, the owner's default) on REAL Claude Code with the real
// `claude` login, in a hidden app. At most 8 real turns; every bound below is a hard timeout.
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/qa-claude-core.ts --out <dir> [--port 19710] [--part a|b]
//
// part a: new chat sent at once, second message, long turn + queued follow-up, Stop in a tool call,
//         message right after Stop, Stop right after send (twice), Stop then switch chat and back.
// part b: app restarts on the same profile (still one computer, one Y2 per project), the stopped
//         chat after a restart, the next message runs.
// Needs stack.ts running in the same --out. Page screenshots only (CDP).
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
	assistantTexts,
	attach,
	chooseClaudeCode,
	clickStop,
	db,
	finish,
	lastAssistant,
	makeEnv,
	makeRepo,
	newChatKey,
	openApp,
	pairProfile,
	paneState,
	press,
	sendText,
	shot,
	sleepProcesses,
	stopButton,
	storeChatCount,
	waitFor,
} from "./qa-lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "19710" },
		part: { type: "string", default: "a" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const part = String(values.part);
const results: Record<string, unknown> = { part };
const env = (() => {
	const e = makeEnv(resolve(values.out), "qa-core", Number(values.port));
	return e;
})();
const repo = join(env.work, "code", "qa-app");
const overall = setTimeout(() => {
	console.error("[qa] overall timeout");
	results.timedOut = true;
	finish(env, results, `core-${part}`, 2);
}, 570_000);
overall.unref?.();
for (const event of ["uncaughtException", "unhandledRejection"] as const)
	process.on(event, (error) => {
		console.error(`[qa] ${event}:`, error);
		results.crash = String(error).slice(0, 400);
		finish(env, results, `core-${part}`, 1);
	});

const answered = (
	c: Parameters<typeof lastAssistant>[0],
	word: string,
	ms = 150_000,
) =>
	waitFor(
		c,
		`[...document.querySelectorAll('[data-role=assistant]')].some(e => new RegExp('^\\\\s*${word}[.!]?\\\\s*$', 'i').test(e.innerText.trim()))`,
		ms,
	);
const serverChats = async () =>
	(
		await db<{ n: string; rows: string }>(
			env,
			"select count(*)::text n, coalesce(string_agg(left(id::text,8)||':'||title, ' | ') filter (where title ilike '%new session%'), '') rows from agent_session where user_id is not null and chat_role is null",
		)
	)[0];

mkdirSync(env.shots, { recursive: true });
try {
	if (part === "a") {
		makeRepo(env, repo);
		await pairProfile(env, [repo]);
		const c = await openApp(env);
		const before = await serverChats();
		results.serverChatsBefore = before;

		// ---- row 1: New chat, Claude Code, send at once; ONE chat, the reply in it, the second message in the same chat
		await newChatKey(c);
		const t0 = Date.now();
		results.row1_picked = await chooseClaudeCode(c, results);
		const sentAt = Date.now() - t0;
		results.row1_sent = await sendText(c, "Reply with exactly: ok", true);
		results.row1_msFromHotkeyToSend = sentAt;
		await waitFor(c, `location.pathname.includes('/thread/')`, 20_000);
		results.chatPath = await c.eval<string>("location.pathname", false);
		results.row1_replied = await answered(c, "ok");
		results.row1_replySeconds = Math.round((Date.now() - t0) / 1000);
		results.row1_state = await paneState(c);
		await shot(c, env.shots, "1-first");
		results.row1_storeChats = await storeChatCount(c);
		results.row1_serverChatsAfter = await serverChats();
		results.row1_second_sent = await sendText(c, "Reply with exactly: ok2");
		results.row1_second_replied = await answered(c, "ok2");
		results.row1_sameChat = await c.eval<boolean>(
			`location.pathname === ${JSON.stringify(results.chatPath)}`,
			false,
		);
		results.row1_storeChatsAfterSecond = await storeChatCount(c);
		results.row1_serverChatsAfterSecond = await serverChats();
		await shot(c, env.shots, "1-second");

		// ---- row 3: a long turn, a follow-up sent while it runs (queued), the order of the answers
		const t3 = Date.now();
		await sendText(
			c,
			"Run the shell command `sleep 20` and then reply with exactly: long",
		);
		results.row3_running = await waitFor(
			c,
			`document.querySelector('button[aria-label="Stop"]')`,
			60_000,
		);
		results.row3_queuedSent = await sendText(c, "Reply with exactly: queued");
		await shot(c, env.shots, "3-queued");
		results.row3_longAnswered = await answered(c, "long");
		results.row3_longSeconds = Math.round((Date.now() - t3) / 1000);
		results.row3_queuedAnswered = await answered(c, "queued");
		const texts = await assistantTexts(c);
		const iLong = texts.findIndex((t) => /^long/i.test(t));
		const iQueued = texts.findIndex((t) => /^queued/i.test(t));
		results.row3_order = { iLong, iQueued, ok: iLong >= 0 && iQueued > iLong };
		results.row3_duplicates = texts.filter((t) => /^queued/i.test(t)).length;
		results.row3_state = await paneState(c);

		// ---- row 4a: Stop in the middle of a tool call
		results.row4a_sent = await sendText(
			c,
			"Run the shell command `sleep 90` and then reply with exactly: done",
		);
		results.row4a_running = await waitFor(
			c,
			`document.querySelector('button[aria-label="Stop"]')`,
			60_000,
		);
		await delay(9000);
		results.row4a_sleepBeforeStop = sleepProcesses("sleep 90");
		await shot(c, env.shots, "4a-before-stop");
		const tStop = Date.now();
		results.row4a_clicked = await clickStop(c);
		results.row4a_settled = await waitFor(
			c,
			`!document.querySelector('button[aria-label="Stop"]')`,
			20_000,
		);
		results.row4a_settleMs = Date.now() - tStop;
		await delay(2500);
		results.row4a_state = await paneState(c);
		results.row4a_sleepAfterStop = sleepProcesses("sleep 90");
		await shot(c, env.shots, "4a-after-stop");

		// ---- row 4b: a message right after Stop runs, and nothing restarts
		results.row4b_sent = await sendText(c, "Reply with exactly: ok3");
		results.row4b_answered = await answered(c, "ok3");
		results.row4b_sleepAfter = sleepProcesses("sleep 90");
		results.row4b_state = await paneState(c);
		await shot(c, env.shots, "4b-after-ok3");

		// ---- row 4c: Stop right after send, twice in a row; the chat stays; the next message runs
		await sendText(c, "Reply with exactly: ok4", true);
		await delay(120);
		results.row4c_click1 = await clickStop(c);
		await delay(60);
		results.row4c_click2 = await clickStop(c);
		results.row4c_settled = await waitFor(
			c,
			`!document.querySelector('button[aria-label="Stop"]')`,
			20_000,
		);
		await delay(2000);
		results.row4c_state = await paneState(c);
		await shot(c, env.shots, "4c-after-fast-stop");
		results.row4c_next_sent = await sendText(c, "Reply with exactly: ok5");
		results.row4c_next_answered = await answered(c, "ok5");
		results.row4c_state_after = await paneState(c);

		// ---- row 4e: Stop, switch to another chat and back: the chat is intact
		const chatPath = results.chatPath as string;
		await c.eval(
			`(() => { const rows = [...document.querySelectorAll('li.sidebar-chat-row button.sidebar-chat')]; const other = rows.find(b => !location.pathname.includes(b.closest('li').dataset.chatId || '@')); other?.click(); })()`,
			false,
		);
		await delay(2500);
		results.row4e_other = await paneState(c);
		await shot(c, env.shots, "4e-other");
		await c.eval(
			`(() => { const id = ${JSON.stringify(chatPath.split("/thread/")[1])}; document.querySelector('li.sidebar-chat-row[data-chat-id="' + id + '"] button.sidebar-chat')?.click(); })()`,
			false,
		);
		await delay(3000);
		results.row4e_back = await paneState(c);
		results.row4e_backSameChat = await c.eval<boolean>(
			`location.pathname === ${JSON.stringify(chatPath)}`,
			false,
		);
		await shot(c, env.shots, "4e-back");
		results.finalServerChats = await serverChats();
		results.finalStoreChats = await storeChatCount(c);
		finish(env, results, "core-a", 0);
	}
	if (part === "b") {
		// Reuses part a's profile (makeEnv above removed nothing: rmSync ran on the NEW dir only when part a ran first).
		finish(env, { note: "part b is run by qa-claude-restart.ts" }, "core-b", 0);
	}
} catch (error) {
	results.error = String(error).slice(0, 500);
	finish(env, results, `core-${part}`, 1);
}
void readFileSync;
void attach;
void press;
void lastAssistant;
void stopButton;
