// Stop right after send, at several delays, with the SCRIPTED model (no real turns): the window's
// Stop must stop a turn that is still starting (registering) as well as one that runs. The model
// answers after 4 s here, so a Stop that did not take effect shows as an answer.
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/qa-claude-stoprace.ts --out <dir> [--port 19730]
//
// Needs stack.ts running in the same --out. Flag OFF (the default). Page screenshots only (CDP).
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
	assistantTexts,
	chooseScripted,
	clickStop,
	finish,
	makeEnv,
	makeRepo,
	newChatKey,
	openApp,
	pairProfile,
	paneState,
	sendText,
	shot,
	waitFor,
} from "./qa-lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "19730" },
		delays: { type: "string", default: "0,40,100,200,400,900,2000" },
		chats: { type: "boolean", default: false },
		"slow-prepare": { type: "boolean", default: false },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const env = makeEnv(out, "qa-stoprace", Number(values.port));
env.scripted = true;
const repo = join(env.work, "code", "race-app");
const results: Record<string, unknown> = {};
const overall = setTimeout(() => {
	results.timedOut = true;
	finish(env, results, "stoprace", 2);
}, 540_000);
overall.unref?.();
process.on("unhandledRejection", (error) => {
	results.crash = String(error).slice(0, 300);
	finish(env, results, "stoprace", 1);
});
writeFileSync(join(out, "model-delay-ms"), "4000");
try {
	makeRepo(env, repo);
	if (values["slow-prepare"]) {
		// `git worktree add` runs post-checkout: the chat's worktree takes 2 s to prepare.
		const hook = join(repo, ".git", "hooks", "post-checkout");
		writeFileSync(hook, "#!/bin/sh\nsleep 2\n", { mode: 0o755 });
	}
	await pairProfile(env, [repo]);
	const c = await openApp(env);
	await newChatKey(c);
	await waitFor(c, `document.querySelector('[data-kind=where-it-runs]')`);
	results.model = await chooseScripted(c);
	if (!results.model) {
		results.error =
			"no scripted model in the picker (would send real Claude turns): stopping";
		finish(env, results, "stoprace", 1);
	}
	const trials: Record<string, unknown>[] = [];
	let first = true;
	for (const ms of String(values.delays).split(",").map(Number)) {
		// --chats: every trial is the FIRST message of a new chat (its worktree is made then:
		// with --slow-prepare that takes 2 s, so the send is long "starting" when Stop is pressed).
		if (values.chats) {
			await newChatKey(c);
			await waitFor(c, `document.querySelector('[data-kind=where-it-runs]')`);
			await chooseScripted(c);
		}
		const before = (await assistantTexts(c)).length;
		const sent = await sendText(c, `message after ${ms} ms`, true);
		await delay(ms);
		const clicked = await clickStop(c);
		const t0 = Date.now();
		// 7 s: longer than the model's 4 s, so a turn that was not stopped answers.
		await delay(7000);
		const state = await paneState(c);
		const after = (await assistantTexts(c)).length;
		trials.push({
			delayMs: ms,
			sent,
			clicked,
			answeredAfterStop: after > before,
			stopButtonShowing: state.stop,
			stoppedLine: state.stopped,
			stateAfterMs: Date.now() - t0,
			path: state.path,
			model: state.model,
		});
		if (first) await shot(c, env.shots, `race-first-${ms}`);
		first = false;
	}
	results.trials = trials;
	// the chat still runs a message after all those Stops
	writeFileSync(join(out, "model-delay-ms"), "0");
	results.finalSent = await sendText(c, "final message");
	results.finalAnswered = await waitFor(
		c,
		`[...document.querySelectorAll('[data-role=assistant]')].some(e => /Hello there, friend/.test(e.innerText))`,
		60_000,
	);
	results.finalState = await paneState(c);
	await shot(c, env.shots, "race-final");
	finish(env, results, "stoprace", 0);
} catch (error) {
	results.error = String(error).slice(0, 400);
	finish(env, results, "stoprace", 1);
}
