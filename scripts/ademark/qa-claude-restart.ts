// QA matrix rows 7, 8 and 13 with the SCRIPTED model (no real turns), flag OFF:
//   row 8   three restarts on the same profile: the same paired computer (one active local_device
//           row), one computer Y2 per project
//   row 7   the app is KILLED (SIGKILL) in the middle of a turn, and again during first-message
//           setup (slow worktree): after relaunch the 'Interrupted when ytimesy closed' notice
//           shows, nothing starts by itself, and the next message runs
//   row 13  a non-git folder with spaces and unicode in its name: the first message runs there
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/qa-claude-restart.ts --out <dir> [--port 19740]
//
// Needs stack.ts running in the same --out. Page screenshots only (CDP).
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
	assistantTexts,
	attach,
	chooseScripted,
	db,
	finish,
	makeEnv,
	makeRepo,
	newChatKey,
	openApp,
	pageText,
	pairProfile,
	paneState,
	sendText,
	shot,
	startApp,
	waitFor,
} from "./qa-lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "19740" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const env = makeEnv(out, "qa-restart", Number(values.port));
env.scripted = true;
const repo = join(env.work, "code", "restart-app");
const unicodeDir = join(env.work, "code", "my proj é 日本 (qa)");
const results: Record<string, unknown> = {};
const overall = setTimeout(() => {
	results.timedOut = true;
	finish(env, results, "restart", 2);
}, 560_000);
overall.unref?.();
process.on("unhandledRejection", (error) => {
	results.crash = String(error).slice(0, 300);
	finish(env, results, "restart", 1);
});
const HELLO = `[...document.querySelectorAll('[data-role=assistant]')].some(e => /Hello there, friend/.test(e.innerText))`;
const status = (c: Awaited<ReturnType<typeof openApp>>) =>
	c.eval<{ paired: boolean; deviceId?: string }>(
		`window.ytimesyDesktop.local.status()`,
		false,
	);
const devices = async () =>
	db<{ id: string; revoked: boolean }>(
		env,
		"select left(id::text,8) id, revoked_at is not null revoked from local_device order by created_at",
	);
const y2 = async () =>
	db<{ project: string; place: string; device: string | null }>(
		env,
		"select left(project_id::text,8) project, execution_place place, left(device_id::text,8) device from agent_session where chat_role='y2' order by created_at",
	);
const kill9 = (pid: number) => {
	try {
		process.kill(pid, "SIGKILL");
	} catch {
		// gone already
	}
};
const allApps = () => env.launched.map((app) => app.pid);

try {
	makeRepo(env, repo);
	mkdirSync(unicodeDir, { recursive: true });
	writeFileSync(join(unicodeDir, "notes.txt"), "plain files, no git\n");
	await pairProfile(env, [repo, unicodeDir]);
	results.devicesAfterPair = await devices();

	// ---- row 8: three restarts
	const ids: (string | undefined)[] = [];
	for (let i = 0; i < 3; i++) {
		const c = await openApp(env);
		const st = await status(c);
		ids.push(st.deviceId);
		await delay(1500);
		await env.launched[env.launched.length - 1]?.quit();
	}
	results.row8_deviceIds = ids;
	results.row8_sameDevice = new Set(ids).size === 1 && Boolean(ids[0]);
	results.row8_devices = await devices();
	results.row8_y2 = await y2();

	// ---- row 7a: SIGKILL in the middle of a turn
	writeFileSync(join(out, "model-delay-ms"), "9000");
	const c1 = await openApp(env);
	await newChatKey(c1);
	await waitFor(c1, `document.querySelector('[data-kind=where-it-runs]')`);
	results.model = await chooseScripted(c1);
	if (!results.model) throw new Error("no scripted model in the picker");
	await sendText(c1, "a turn that will be killed", true);
	await waitFor(c1, `location.pathname.includes('/thread/')`, 20_000);
	const chatPath = await c1.eval<string>("location.pathname", false);
	results.chatPath = chatPath;
	await waitFor(
		c1,
		`document.querySelector('button[aria-label="Stop"]')`,
		20_000,
	);
	await delay(2500);
	kill9(env.launched[env.launched.length - 1]?.pid ?? 0);
	await delay(2000);
	writeFileSync(join(out, "model-delay-ms"), "0");
	// relaunch and open the chat
	startApp(env);
	const c2 = await attach(env);
	await waitFor(c2, `document.querySelector('textarea')`, 60_000);
	await delay(2500);
	await c2.send("Page.navigate", { url: `${env.stack.origin}${chatPath}` });
	await waitFor(c2, `document.querySelector('.session-title-copy')`, 30_000);
	await delay(4000);
	results.row7a_text = (await pageText(c2)).includes(
		"Interrupted when ytimesy closed",
	);
	results.row7a_state = await paneState(c2);
	await shot(c2, env.shots, "7a-after-kill");
	// nothing starts by itself: wait past the model's old 9 s delay
	await delay(12_000);
	results.row7a_assistantsAfterWait = (await assistantTexts(c2)).length;
	results.row7a_stopShowing = (await paneState(c2)).stop;
	results.row7a_next_sent = await sendText(c2, "the message after the kill");
	results.row7a_next_answered = await waitFor(c2, HELLO, 60_000);
	await shot(c2, env.shots, "7a-next");
	await env.launched[env.launched.length - 1]?.quit();

	// ---- row 7b: SIGKILL during first-message setup (the worktree takes 2 s to make)
	writeFileSync(
		join(repo, ".git", "hooks", "post-checkout"),
		"#!/bin/sh\nsleep 2\n",
		{
			mode: 0o755,
		},
	);
	const c3 = await openApp(env);
	await newChatKey(c3);
	await waitFor(c3, `document.querySelector('[data-kind=where-it-runs]')`);
	await chooseScripted(c3);
	await sendText(c3, "killed while preparing", true);
	await waitFor(c3, `location.pathname.includes('/thread/')`, 20_000);
	const path3 = await c3.eval<string>("location.pathname", false);
	await delay(700);
	kill9(env.launched[env.launched.length - 1]?.pid ?? 0);
	await delay(2500);
	startApp(env);
	const c4 = await attach(env);
	await waitFor(c4, `document.querySelector('textarea')`, 60_000);
	await delay(2500);
	await c4.send("Page.navigate", { url: `${env.stack.origin}${path3}` });
	await delay(6000);
	results.row7b_state = await paneState(c4);
	results.row7b_text = (await pageText(c4)).includes(
		"Interrupted when ytimesy closed",
	);
	await shot(c4, env.shots, "7b-after-kill");
	results.row7b_next_sent = await sendText(
		c4,
		"the message after the setup kill",
	);
	results.row7b_next_answered = await waitFor(c4, HELLO, 60_000);
	await shot(c4, env.shots, "7b-next");
	await env.launched[env.launched.length - 1]?.quit();

	// ---- row 13: a non-git folder with spaces and unicode in its name (its own profile)
	const env2 = makeEnv(out, "qa-unicode", Number(values.port) + 1);
	env2.scripted = true;
	await pairProfile(env2, [unicodeDir]);
	const c5 = await openApp(env2);
	await newChatKey(c5);
	await waitFor(c5, `document.querySelector('[data-kind=where-it-runs]')`);
	results.row13_model = await chooseScripted(c5);
	results.row13_folderChip = await c5.eval<string>(
		`(document.querySelector('[data-kind=local-folder]')?.textContent || '').trim().slice(0, 80)`,
		false,
	);
	results.row13_sent = await sendText(
		c5,
		"hello from a folder with spaces",
		true,
	);
	results.row13_answered = await waitFor(c5, HELLO, 90_000);
	await delay(1500);
	results.row13_text = (await pageText(c5)).slice(0, 1200);
	await shot(c5, env2.shots, "13-unicode");
	results.row13_gitInit = existsSync(join(unicodeDir, ".git"));
	const worktrees = join(env.work, "code");
	results.row13_siblings = readdirSync(worktrees).filter(
		(n) => n.startsWith(".ytimesy") || n.includes("ytimesy"),
	);
	results.row13_state = await paneState(c5);
	for (const app of env2.launched) app.kill();
	finish(env, results, "restart", 0);
} catch (error) {
	results.error = String(error).slice(0, 500);
	finish(env, results, "restart", 1);
}
void allApps;
