// A chat keeps its own model across thread switches, in the real desktop app (hidden window,
// throwaway profile, HOME and database, the stack's scripted model reached with a saved
// Anthropic key, so this computer offers several models of one provider):
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/model-stick-proof.ts --out <dir> [--port 19483]
//
// Needs stack.ts running in the same --out. Chat A is sent on model X, chat B on model Y. Then:
// switch to A, to B and back to A (after the replies finished, and again while A is still
// working); reload the window; restart the app; a chat whose model is no longer offered; a chat
// imported from a coding session. After each step the composer's model chip is read, and a
// send from A records the model the scripted server was asked for. A development build that
// pushes [time, writer, chat, from, to] rows to window.__mt has them added to each step.
// Page evaluation, page screenshots and real key events over CDP only; never the screen.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
	claude21Records,
	claudeFile,
	writeJsonl,
} from "../../src/local-sessions/test-fixtures";
import type { Cdp } from "./lib";
import {
	db,
	finish,
	makeEnv,
	makeRepo,
	newChatKey,
	openApp,
	pairProfile,
	press,
	sendText,
	shot,
	waitFor,
} from "./qa-lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "19483" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const env = makeEnv(out, "model-stick", Number(values.port));
env.scripted = true;
env.home = join(env.work, "home");
mkdirSync(env.home, { recursive: true });
const repo = join(env.work, "code", "stick-app");
/** A model this computer does not offer (no Claude Code login in the throwaway HOME). */
const GONE = "local/claude-code/claude-opus-4-1";
// One coding session on disk for the import step.
writeJsonl(
	claudeFile(env.sessionsHome, repo, "stick-import"),
	claude21Records(repo),
);
const results: Record<string, unknown> = {};
const steps: Record<string, unknown>[] = [];
const overall = setTimeout(() => {
	results.timedOut = true;
	finish(env, { ...results, steps }, "model-stick", 2);
}, 540_000);
overall.unref?.();
for (const event of ["uncaughtException", "unhandledRejection"] as const)
	process.on(event, (error) => {
		results.crash = String(error).slice(0, 400);
		finish(env, { ...results, steps }, "model-stick", 1);
	});

const chip = (c: Cdp) =>
	c.eval<string>(
		`(document.querySelector('#session-harness-select')?.textContent || '').trim().slice(0, 60)`,
		false,
	);
const path = (c: Cdp) => c.eval<string>("location.pathname", false);
const repliesIn = (c: Cdp) =>
	c.eval<number>(
		`[...document.querySelectorAll('[data-role=assistant]')].filter(e => /Hello there/.test(e.innerText)).length`,
		false,
	);
/** The model of the last request the scripted server got, and its first user text. */
function lastModelAsked() {
	const lines = readFileSync(join(out, "model-requests.jsonl"), "utf8")
		.split("\n")
		.filter(Boolean);
	const last = lines.at(-1);
	if (!last) return null;
	const row = JSON.parse(last) as { body: string };
	const body = JSON.parse(row.body) as { model?: string };
	return { model: body.model ?? null, requests: lines.length };
}
async function pickModel(c: Cdp, index: number) {
	await waitFor(c, `document.querySelector('#session-harness-select')`);
	await c.eval(
		`document.querySelector('#session-harness-select').click()`,
		false,
	);
	await waitFor(
		c,
		`document.querySelector('[data-local-source] [data-model-option]')`,
	);
	const picked = await c.eval<string>(
		`(() => { const all = [...document.querySelectorAll('[data-local-source] [data-model-option]')]; window.__options = all.map(e => e.title); const o = all[${index}]; if (!o) return ''; o.click(); return o.title; })()`,
		false,
	);
	results.options ??= await c.eval<string[]>("window.__options", false);
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	await delay(400);
	return picked;
}
async function openChat(c: Cdp, id: string) {
	await c.eval(
		`(() => { const b = document.querySelector('li.sidebar-chat-row[data-chat-id="${id}"] button.sidebar-chat'); if (!b) return false; b.click(); return true; })()`,
		false,
	);
	await waitFor(c, `location.pathname.endsWith(${JSON.stringify(id)})`, 15_000);
	// The chat's view lands and every effect settles.
	await delay(2500);
}
const idOf = (p: string) => p.split("/").at(-1) ?? "";
async function record(c: Cdp, step: string, expect: string | RegExp) {
	const shown = await chip(c);
	// Development trace (a build with the model-trace hook): which writer set the model.
	const trace = await c
		.eval<unknown[] | null>(
			"(() => { const t = window.__mt || null; window.__mt = []; return t; })()",
			false,
		)
		.catch(() => null);
	const row = {
		step,
		...(trace?.length ? { trace } : {}),
		chat: idOf(await path(c)).slice(0, 8),
		chip: shown,
		expect: String(expect),
		ok: typeof expect === "string" ? shown === expect : expect.test(shown),
	};
	steps.push(row);
	console.log(JSON.stringify(row));
	return row.ok;
}

try {
	makeRepo(env, repo);
	await pairProfile(env, [repo]);
	let c = await openApp(env);
	const sidebarOpen = () =>
		c.eval(
			`(() => { const b = document.querySelector('.left-sidebar-toggle'); if (document.documentElement.dataset.sidebar !== 'open') b?.click(); })()`,
			false,
		);
	await sidebarOpen();

	// ---- chat A on model X
	await newChatKey(c);
	await delay(800);
	results.pickedX = await pickModel(c, 0);
	const X = await chip(c);
	results.sentA1 = await sendText(c, "alpha one");
	// The app's first send can land before the new chat takes sends: try once more.
	if (!results.sentA1) {
		await delay(3000);
		results.sentA1 = await sendText(c, "alpha one");
	}
	await delay(1500);
	await shot(c, env.shots, "a1-sent");
	await waitFor(c, `location.pathname.includes('/thread/')`, 20_000);
	await waitFor(
		c,
		`[...document.querySelectorAll('[data-role=assistant]')].some(e => /Hello there/.test(e.innerText))`,
		60_000,
	);
	const A = idOf(await path(c));
	results.sendA1 = lastModelAsked();
	await delay(1500);
	await record(c, "A after its reply", X);

	// ---- chat B on model Y
	await newChatKey(c);
	await delay(800);
	results.pickedY = await pickModel(c, 1);
	const Y = await chip(c);
	await sendText(c, "bravo one");
	await waitFor(
		c,
		`location.pathname.includes('/thread/') && !location.pathname.endsWith(${JSON.stringify(A)})`,
		20_000,
	);
	await waitFor(
		c,
		`[...document.querySelectorAll('[data-role=assistant]')].some(e => /Hello there/.test(e.innerText))`,
		60_000,
	);
	const B = idOf(await path(c));
	results.sendB1 = lastModelAsked();
	await delay(1500);
	results.ids = { A, B, X, Y };
	await record(c, "B after its reply", Y);

	// ---- switch A, B, A (replies finished)
	await openChat(c, A);
	await record(c, "switch to A", X);
	await openChat(c, B);
	await record(c, "switch to B", Y);
	await openChat(c, A);
	await record(c, "back to A", X);
	await sendText(c, "alpha two");
	await waitFor(
		c,
		`[...document.querySelectorAll('[data-role=assistant]')].filter(e => /Hello there/.test(e.innerText)).length >= 2`,
		60_000,
	);
	results.sendA2 = lastModelAsked();
	await delay(1500);
	await record(c, "A after its second reply", X);

	// ---- switch while A is still working
	writeFileSync(join(out, "model-delay-ms"), "9000");
	await sendText(c, "alpha three");
	await delay(1200);
	await openChat(c, B);
	await record(c, "to B while A works", Y);
	await openChat(c, A);
	await record(c, "back to A while it works", X);
	await waitFor(
		c,
		`[...document.querySelectorAll('[data-role=assistant]')].filter(e => /Hello there/.test(e.innerText)).length >= 3`,
		60_000,
	);
	writeFileSync(join(out, "model-delay-ms"), "0");
	results.sendA3 = lastModelAsked();
	await delay(2000);
	await record(c, "A after the slow reply", X);
	await openChat(c, B);
	await record(c, "B after A's slow reply", Y);

	// ---- reload the window
	await c.send("Page.reload");
	await delay(4000);
	await waitFor(c, `document.querySelector('li.sidebar-chat-row')`, 60_000);
	await sidebarOpen();
	await delay(1500);
	await record(c, "B after reload", Y);
	await openChat(c, A);
	await record(c, "A after reload", X);
	await openChat(c, B);
	await record(c, "B again after reload", Y);
	await openChat(c, A);
	await sendText(c, "alpha four");
	await waitFor(
		c,
		`[...document.querySelectorAll('[data-role=assistant]')].filter(e => /Hello there/.test(e.innerText)).length >= 4`,
		60_000,
	);
	results.sendA4 = lastModelAsked();

	// ---- chat C on Haiku, then its model is no longer offered (a model this computer
	// cannot run: no Claude Code login in this HOME)
	await newChatKey(c);
	await delay(800);
	results.pickedZ = await pickModel(c, 2);
	const Z = await chip(c);
	await sendText(c, "charlie one");
	await waitFor(
		c,
		`location.pathname.includes('/thread/') && ![${JSON.stringify(A)}, ${JSON.stringify(B)}].some(id => location.pathname.endsWith(id))`,
		20_000,
	);
	await waitFor(
		c,
		`[...document.querySelectorAll('[data-role=assistant]')].some(e => /Hello there/.test(e.innerText))`,
		60_000,
	);
	const C = idOf(await path(c));
	results.sendC1 = lastModelAsked();
	await delay(1500);
	// The model is gone from what this computer offers: the server's record and the
	// computer's copy both name it (a fresh page after the restart has no choice of its own).
	await db(env, "update agent_session set listed_model_id = $1 where id = $2", [
		GONE,
		C,
	]);
	results.goneSet = await c.eval<boolean>(
		`window.ytimesyDesktop.chats.rememberView({ chatId: ${JSON.stringify(C)}, fields: { listedModelId: ${JSON.stringify(GONE)} } })`,
	);

	// ---- restart the app
	for (const app of env.launched) await app.quit();
	env.launched.length = 0;
	c.close();
	c = await openApp(env);
	await sidebarOpen();
	await waitFor(
		c,
		`document.querySelector('li.sidebar-chat-row[data-chat-id="${A}"]')`,
		60_000,
	);
	await openChat(c, B);
	await record(c, "B after restart", Y);
	await openChat(c, A);
	await record(c, "A after restart", X);
	await sendText(c, "alpha five");
	await waitFor(
		c,
		`[...document.querySelectorAll('[data-role=assistant]')].filter(e => /Hello there/.test(e.innerText)).length >= 5`,
		60_000,
	);
	results.sendA5 = lastModelAsked();
	results.repliesInA = await repliesIn(c);

	// ---- the chat whose model is no longer offered: it keeps it (never another chat's model)
	await openChat(c, C);
	await record(
		c,
		"C (model no longer offered)",
		new RegExp(`^(?!.*(${X}|${Y}|${Z})).*$`),
	);
	const before = lastModelAsked()?.requests ?? 0;
	await sendText(c, "charlie two", true);
	await delay(4000);
	const after = lastModelAsked();
	results.sendCGone = {
		requestsBefore: before,
		requestsAfter: after?.requests ?? 0,
		model: (after?.requests ?? 0) > before ? after?.model : null,
	};
	await openChat(c, A);
	await record(c, "A after C", X);

	// ---- a chat imported from a session
	await c.eval(`window.ytimesyDesktop.local.agentSessions.importStart()`);
	for (let i = 0; i < 60; i++) {
		const status = await c.eval<{ phase: string; imported: number }>(
			`window.ytimesyDesktop.local.agentSessions.importStatus()`,
		);
		if (status.phase !== "running" && status.imported >= 1) break;
		await delay(1000);
	}
	const known = [A, B, C];
	for (let i = 0; i < 20; i++) {
		await c.eval(
			`document.querySelectorAll('.sidebar-settled-toggle[aria-expanded="false"]').forEach(b => b.click())`,
			false,
		);
		if (
			await c.eval<boolean>(
				`[...document.querySelectorAll('li.sidebar-chat-row')].some(r => /Parser fix|fix the parser/i.test(r.textContent))`,
				false,
			)
		)
			break;
		await delay(1000);
	}
	await waitFor(
		c,
		`[...document.querySelectorAll('li.sidebar-chat-row')].some(r => /Parser fix|fix the parser/i.test(r.textContent))`,
		60_000,
	);
	const I = await c.eval<string>(
		`[...document.querySelectorAll('li.sidebar-chat-row')].find(r => /Parser fix|fix the parser/i.test(r.textContent) && !${JSON.stringify(known)}.includes(r.dataset.chatId))?.dataset.chatId || ''`,
		false,
	);
	results.importedId = I;
	if (I) {
		await openChat(c, I);
		const imported = await chip(c);
		results.importedChip = imported;
		await openChat(c, A);
		await record(c, "A after the imported chat", X);
		await openChat(c, I);
		await record(c, "imported chat again", imported);
		await openChat(c, B);
		await record(c, "B after the imported chat", Y);
	}

	const sends = [
		results.sendA2,
		results.sendA3,
		results.sendA4,
		results.sendA5,
	] as ({
		model: string | null;
	} | null)[];
	const modelX = (results.sendA1 as { model: string | null } | null)?.model;
	results.sendsFromAOnX = sends.map((s) => s?.model === modelX);
	results.allChipsOk = steps.every((s) => s.ok);
	const gone = results.sendCGone as { model: string | null };
	results.pass =
		results.allChipsOk === true &&
		(gone.model === null ||
			![
				modelX,
				(results.sendB1 as { model: string | null } | null)?.model,
			].includes(gone.model)) &&
		(results.sendsFromAOnX as boolean[]).every(Boolean) &&
		modelX !== (results.sendB1 as { model: string | null } | null)?.model;
	finish(env, { ...results, steps }, "model-stick", results.pass ? 0 : 1);
} catch (error) {
	results.error = String(error).slice(0, 400);
	finish(env, { ...results, steps }, "model-stick", 1);
}
