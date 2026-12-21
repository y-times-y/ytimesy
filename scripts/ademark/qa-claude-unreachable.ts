// QA matrix row 11, flag OFF: the app is up, then the STACK (web Worker, edge, hub) is killed and a
// message is sent. The page must show a clear short line (or run it), never hang on 'Working on it…'
// / 'Starting…'. SCRIPTED model, no real turns. RUN THIS LAST: it kills the stack.
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/qa-claude-unreachable.ts --out <dir> [--port 19780]
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
	assistantTexts,
	chooseScripted,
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
	waitFor,
} from "./qa-lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "19780" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const env = makeEnv(out, "qa-unreachable", Number(values.port));
env.scripted = true;
const repo = join(env.work, "code", "offline-app");
const results: Record<string, unknown> = {};
const overall = setTimeout(() => {
	results.timedOut = true;
	finish(env, results, "unreachable", 2);
}, 400_000);
overall.unref?.();
process.on("unhandledRejection", (error) => {
	results.crash = String(error).slice(0, 300);
	finish(env, results, "unreachable", 1);
});
const HELLO = `[...document.querySelectorAll('[data-role=assistant]')].filter(e => /Hello there, friend/.test(e.innerText)).length`;
try {
	makeRepo(env, repo);
	await pairProfile(env, [repo]);
	const c = await openApp(env);
	await newChatKey(c);
	await waitFor(c, `document.querySelector('[data-kind=where-it-runs]')`);
	results.model = await chooseScripted(c);
	await sendText(c, "first message while the server is up", true);
	results.firstAnswered = await waitFor(c, `${HELLO} >= 1`, 90_000);
	await delay(2500);
	await shot(c, env.shots, "11-before-kill");
	const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
		pid: number;
		workerPid: number;
	};
	for (const pid of [stack.workerPid, stack.pid]) {
		try {
			process.kill(pid, "SIGKILL");
		} catch {
			// gone
		}
	}
	await delay(2500);
	const t0 = Date.now();
	const known = new Set((await pageText(c)).split("\n"));
	results.secondSent = await sendText(c, "second message with the server gone");
	// 45 s: a clear line or an answer must show; the same spinner for the whole time is a hang
	let outcome = "none";
	for (let i = 0; i < 45; i++) {
		await delay(1000);
		const text = await pageText(c);
		const answered = (await c.eval<number>(HELLO, false)) >= 2;
		if (answered) {
			outcome = "answered";
			break;
		}
		const line = text
			.split("\n")
			.find(
				(l) =>
					!known.has(l) &&
					!/second message with the server gone/.test(l) &&
					/offline|reach|connect|try again|could not|couldn't|failed|unavailable/i.test(
						l,
					),
			);
		if (line) {
			outcome = `line: ${line.slice(0, 120)}`;
			break;
		}
	}
	results.row11_outcome = outcome;
	results.row11_seconds = Math.round((Date.now() - t0) / 1000);
	results.row11_state = await paneState(c);
	results.row11_assistants = (await assistantTexts(c)).length;
	await shot(c, env.shots, "11-after-kill");
	finish(env, results, "unreachable", 0);
} catch (error) {
	results.error = String(error).slice(0, 500);
	finish(env, results, "unreachable", 1);
}
