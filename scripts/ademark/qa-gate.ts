// QA gate for the Codex / GPT local route in the real desktop app (hidden window, throwaway
// profile, ports and database; the Codex CLI's login is a COPY in the run's own HOME).
// REAL turns: tiny prompts, counted in <out>/turns.txt (budget 12).
//
//   node --import tsx scripts/ademark/qa-gate.ts --out <dir> --stage new|stops|after|imported [--port 19460]
//
// Needs stack.ts and e2e-real-app.ts running in the same --out (YTIMESY_DEBUG_CODEX_TIER set for
// the app to log each Codex request's tier and status; see the QA notes). Page screenshots only (CDP).
import { execFileSync } from "node:child_process";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
	attachTo,
	COMPOSER,
	clickText,
	enter,
	press,
	waitFor,
} from "./e2e-real-lib";
import type { Cdp } from "./lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "19460" },
		stage: { type: "string" },
		model: { type: "string", default: "GPT-6.2 Sol" },
		db: { type: "string", default: "ademark_8991" },
	},
});
if (!values.out || !values.stage) throw new Error("--out and --stage required");
const out = resolve(values.out);
const stage = String(values.stage);
const shots = join(out, `shots-qa-${stage}`);
mkdirSync(shots, { recursive: true });
const tierFile = join(out, "tier.jsonl");
const turnsFile = join(out, "turns.txt");
const results: Record<string, unknown> = {};
const c = await attachTo(Number(values.port));

const finish = (code: number) => {
	console.log(JSON.stringify(results, null, 1));
	writeFileSync(join(shots, "report.json"), JSON.stringify(results, null, 2));
	process.exit(code);
};
setTimeout(() => {
	results.timedOut = true;
	finish(2);
}, 540_000).unref?.();

const turnsUsed = () =>
	existsSync(turnsFile)
		? readFileSync(turnsFile, "utf8").split("\n").filter(Boolean).length
		: 0;
const spend = (label: string) => {
	if (turnsUsed() >= 12) throw new Error("real-turn budget (12) exhausted");
	appendFileSync(turnsFile, `${label}\n`);
};
async function shot(name: string) {
	try {
		const { data } = await Promise.race([
			c.send<{ data: string }>("Page.captureScreenshot", { format: "png" }),
			delay(8000).then(() => {
				throw new Error("screenshot timed out");
			}),
		]);
		writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
	} catch {
		// best effort
	}
}
const psql = (sql: string) =>
	execFileSync(
		"docker",
		[
			"exec",
			"ytimesy-rehearsal-db",
			"psql",
			"-U",
			"rehearsal",
			"-d",
			String(values.db),
			"-At",
			"-c",
			sql,
		],
		{ encoding: "utf8", timeout: 20_000 },
	).trim();
const tierLines = () =>
	existsSync(tierFile)
		? readFileSync(tierFile, "utf8")
				.split("\n")
				.filter(Boolean)
				.map((l) => JSON.parse(l) as Record<string, unknown>)
		: [];

async function sendText(message: string) {
	for (let attempt = 0; attempt < 8; attempt++) {
		await waitFor(c, COMPOSER, 15_000);
		await c.eval(`${COMPOSER}.focus()`, false);
		await c.eval(`${COMPOSER}.select()`, false);
		await c.send("Input.insertText", { text: message });
		await delay(300);
		if ((await c.eval<string>(`${COMPOSER}.value`, false)) !== message)
			continue;
		await enter(c);
		return true;
	}
	return false;
}
const answered = (text: string, ms: number) =>
	waitFor(
		c,
		`[...document.querySelectorAll('[data-role=assistant]')].some(e => new RegExp('^\\\\s*${text}[.!]?\\\\s*$', 'i').test(e.innerText.trim()))`,
		ms,
	);
const state = () =>
	c.eval<Record<string, unknown>>(
		`(() => { const q = s => document.querySelector(s); const t = document.body.innerText; return {
			path: location.pathname,
			title: (q('.session-title-copy')?.textContent || '').trim().slice(0, 50),
			layout: q('.welcome-panel')?.getAttribute('data-layout'),
			modelChip: (q('#session-harness-select')?.textContent || '').trim().slice(0, 50),
			stopButton: !!q('button[aria-label="Stop"]'),
			stoppedLine: /Stopped/.test(t),
			workingLine: /Working on it/.test(t),
			assistantCount: document.querySelectorAll('[data-role=assistant]').length,
			userCount: document.querySelectorAll('[data-role=user]').length,
			composerPlaceholder: q('textarea')?.getAttribute('placeholder') || null,
			toasts: [...document.querySelectorAll('[data-sonner-toast]')].map(e => e.textContent.trim().slice(0, 140)),
			tail: t.slice(-200).replace(/\\n+/g, ' | '),
		}; })()`,
		false,
	);
async function openPicker() {
	await c.eval(
		`document.querySelector('#session-harness-select').click()`,
		false,
	);
	await waitFor(c, `document.querySelector('[data-model-option]')`, 15_000);
}
async function chooseSpeed(name: "Fast" | "Standard") {
	await openPicker();
	const row = await waitFor(
		c,
		`document.querySelector('[aria-label="Speed"]')`,
		8000,
	);
	if (!row) return { row: false };
	await c.eval(`document.querySelector('[aria-label="Speed"]').click()`, false);
	await waitFor(
		c,
		`[...document.querySelectorAll('[role=option]')].some(e => /fast/i.test(e.textContent))`,
		8000,
	);
	const options = await c.eval<string[]>(
		`[...document.querySelectorAll('[role=option]')].map(e => e.textContent.trim().slice(0, 40))`,
		false,
	);
	await clickText(c, "[role=option]", name);
	await delay(500);
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	await delay(300);
	return { row: true, options };
}
async function newChat(folderName: string) {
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
	await openPicker();
	await clickText(
		c,
		"[data-local-source] [data-model-option]",
		String(values.model),
	);
	await delay(600);
	if (
		await c.eval<boolean>(
			`Boolean(document.querySelector('[data-model-option]'))`,
			false,
		)
	)
		await press(c, { key: "Escape", code: "Escape", vk: 27 });
	await waitFor(
		c,
		`document.querySelector('[data-kind=local-folder]')`,
		10_000,
	);
	// The folder chip: pick the named folder if the chip offers a choice.
	results.folderChip = await c.eval<string>(
		`(document.querySelector('[data-kind=local-folder]')?.innerText || '').slice(0, 80)`,
		false,
	);
	void folderName;
}
const stopClick = () =>
	c.eval<boolean>(
		`(() => { const b = document.querySelector('button[aria-label="Stop"]'); if (!b) return false; b.click(); return true; })()`,
		false,
	);
const chatCounts = () => ({
	serverAgentSessions: psql(
		"select count(*) from agent_session where chat_role is distinct from 'y2'",
	),
	devices: psql("select count(*) from local_device where revoked_at is null"),
});

try {
	await waitFor(c, COMPOSER, 60_000);
	await delay(2500);
	results.start = await state();
	await shot("00-start");

	if (stage === "new") {
		// ---- 1. a new chat, first message at once ----------------------------------------
		results.before = chatCounts();
		await newChat("repo1");
		spend("new: ok");
		await sendText("Reply with exactly: ok");
		await waitFor(c, `location.pathname.includes('/thread/')`, 20_000);
		results.firstAnswered = await answered("ok", 120_000);
		const s1 = await state();
		results.afterFirst = s1;
		await shot("01-first");
		if (process.env.QA_ONLY_FIRST) {
			results.counts = chatCounts();
			finish(0);
		}
		spend("new: ok2");
		await sendText("Reply with exactly: ok2");
		results.secondAnswered = await answered("ok2", 120_000);
		const s2 = await state();
		results.afterSecond = s2;
		results.sameChat = s1.path === s2.path;
		results.after = chatCounts();
		await shot("02-second");
		// ---- 2. Fast ----------------------------------------------------------------------
		const speed = await chooseSpeed("Fast");
		results.fastPicker = speed;
		results.boltShown = await c.eval<boolean>(
			`Boolean(document.querySelector('.harness-select-speed'))`,
			false,
		);
		const before = tierLines().length;
		spend("fast: ok3");
		await sendText("Reply with exactly: ok3");
		results.fastAnswered = await answered("ok3", 120_000);
		await delay(1500);
		results.fastTier = tierLines().slice(before);
		results.fastState = await state();
		await shot("03-fast");
		finish(0);
	}

	if (stage === "stops") {
		const base = await state();
		results.base = base;
		// ---- 3a. Stop during a long tool call ----------------------------------------------
		spend("stop: sleep 60 tool call");
		await sendText(
			"Run the shell command `sleep 60` in the foreground and wait for it to finish, then reply with exactly: done",
		);
		results.toolRunning = await waitFor(
			c,
			`document.querySelector('button[aria-label="Stop"]')`,
			60_000,
		);
		await delay(8000);
		results.beforeStop = await state();
		await shot("10-tool-running");
		await stopClick();
		results.toolStopEnded = await waitFor(
			c,
			`!document.querySelector('button[aria-label="Stop"]')`,
			30_000,
		);
		await delay(2500);
		results.afterToolStop = await state();
		await shot("11-after-tool-stop");
		// ---- Stop then an immediate message --------------------------------------------------
		spend("stop: immediate message ok4");
		await sendText("Reply with exactly: ok4");
		results.immediateAnswered = await answered("ok4", 120_000);
		results.afterImmediate = await state();
		await shot("12-immediate");
		// ---- 3b. Stop before the first token, pressed twice ---------------------------------
		spend("stop: before first token");
		await sendText("Reply with exactly: ok5");
		const gotStop = await waitFor(
			c,
			`document.querySelector('button[aria-label="Stop"]')`,
			15_000,
		);
		let clicks = 0;
		for (let i = 0; i < 2; i++) if (await stopClick()) clicks++;
		results.beforeTokenStop = { gotStop, clicks };
		await delay(4000);
		results.afterBeforeToken = await state();
		await shot("13-before-token");
		// ---- 3c. Stop during streaming ------------------------------------------------------
		spend("stop: streaming");
		await sendText(
			"Write the numbers from 1 to 300, one per line, with no other text.",
		);
		results.streaming = await waitFor(
			c,
			`document.querySelectorAll('[data-role=assistant]').length > 0 && [...document.querySelectorAll('[data-role=assistant]')].some(e => e.innerText.length > 40)`,
			90_000,
		);
		await stopClick();
		results.streamStopEnded = await waitFor(
			c,
			`!document.querySelector('button[aria-label="Stop"]')`,
			30_000,
		);
		await delay(2500);
		results.afterStreamStop = await state();
		await shot("14-stream-stop");
		// ---- Stop then switch chats and back ------------------------------------------------
		const here = String(results.afterStreamStop && base.path);
		const rows = await c.eval<string[]>(
			`[...document.querySelectorAll('.sidebar-scroll li.sidebar-chat-row')].slice(0, 6).map(e => e.getAttribute('data-chat-id'))`,
			false,
		);
		const other = (rows || []).find((id) => id && !here.includes(id));
		if (other) {
			await c.eval(
				`document.querySelector('li.sidebar-chat-row[data-chat-id="${other}"] button.sidebar-chat').click()`,
				false,
			);
			await delay(2500);
			results.switchedAway = await state();
			await c.eval(
				`document.querySelector('li.sidebar-chat-row[data-chat-id="${here.split("/").pop()}"] button.sidebar-chat').click()`,
				false,
			);
			await delay(3000);
			results.switchedBack = await state();
			await shot("15-switched-back");
		}
		results.counts = chatCounts();
		finish(0);
	}

	if (stage === "after") {
		// After an app restart: the chat the last stage stopped.
		results.afterRestart = await state();
		await shot("20-after-restart");
		const chat = await c.eval<string[]>(
			`[...document.querySelectorAll('.sidebar-scroll li.sidebar-chat-row')].slice(0, 4).map(e => e.getAttribute('data-chat-id') + ' ' + (e.querySelector('.sidebar-chat-title')?.textContent || ''))`,
			false,
		);
		results.firstRows = chat;
		const target = String(process.env.QA_CHAT || "");
		if (target) {
			await c.eval(
				`document.querySelector('li.sidebar-chat-row[data-chat-id="${target}"] button.sidebar-chat').click()`,
				false,
			);
			await delay(3500);
		}
		results.opened = await state();
		await shot("21-opened");
		spend("after restart: ok6");
		await sendText("Reply with exactly: ok6");
		results.answeredAfterRestart = await answered("ok6", 120_000);
		results.finalState = await state();
		await shot("22-answered");
		results.counts = chatCounts();
		finish(0);
	}

	if (stage === "imported") {
		const want = String(process.env.QA_IMPORT_TITLE || "");
		results.sidebar = await c.eval<string[]>(
			`[...document.querySelectorAll('.sidebar-scroll li.sidebar-chat-row')].slice(0, 30).map(e => e.getAttribute('data-chat-id')?.slice(0, 8) + ' ' + (e.querySelector('.sidebar-chat-title')?.textContent || '').slice(0, 40) + ' | ' + [...e.querySelectorAll('.sidebar-chat-meta-icon')].map(i => i.getAttribute('data-meta')).join('+'))`,
			false,
		);
		const id = String(process.env.QA_CHAT || "");
		await c.eval(
			`document.querySelector('li.sidebar-chat-row[data-chat-id="${id}"] button.sidebar-chat').click()`,
			false,
		);
		await delay(4000);
		results.opened = await state();
		await shot("30-imported-opened");
		const t0 = Date.now();
		spend(`imported ${want}: ok7`);
		await sendText("Reply with exactly: ok7");
		results.importedAnswered = await answered("ok7", 150_000);
		results.importedSeconds = Math.round((Date.now() - t0) / 1000);
		results.importedState = await state();
		await shot("31-imported-answered");
		finish(0);
	}
	if (stage === "imported-folder") {
		// The folder check only: a message in an imported chat whose folder is spelled through a link (/tmp),
		// stopped as soon as the turn starts (no answer waited for).
		const id = String(process.env.QA_CHAT || "");
		await c.eval(
			`document.querySelector('li.sidebar-chat-row[data-chat-id="${id}"] button.sidebar-chat').click()`,
			false,
		);
		await delay(4000);
		results.opened = await state();
		await sendText("Reply with exactly: ok8");
		const end = Date.now() + 60_000;
		let refused = false;
		let running = false;
		while (Date.now() < end) {
			const text = await c.eval<string>("document.body.innerText", false);
			if (/did not pick this chat's folder/.test(text)) {
				refused = true;
				break;
			}
			if (
				await c.eval<boolean>(
					`!!document.querySelector('button[aria-label="Stop"]')`,
					false,
				)
			) {
				running = true;
				await stopClick();
				break;
			}
			await delay(300);
		}
		results.folderRefused = refused;
		results.turnStarted = running;
		await delay(3000);
		results.after = await state();
		await shot("40-imported-folder");
		finish(0);
	}
	results.unknownStage = stage;
	finish(1);
} catch (error) {
	results.failure = String(error).slice(0, 400);
	results.failState = await state().catch(() => null);
	await shot("failure");
	finish(1);
}
void (null as unknown as Cdp);
