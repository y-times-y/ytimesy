// The reliability battery of ADEMark v2 (our version, scripted model, hidden
// development Electron, own profile/DB/ports, CDP page access only):
//
//   node --import tsx scripts/ademark/reliability.ts --out <dir> --mode on|off --scenarios delivery,lock,netcut,kill,restart [--work-s 150]
//
// Needs stack.ts in the same --out (started with --no-local-first for --mode
// off) and ADEMARK_APP / ADEMARK_APP_DIR for the unpackaged app.
//
// A "work" turn is a scripted model that calls `bash sleep 10` again and again
// until --work-s seconds have passed, then answers "WORK-FINISHED".
//   delivery  3 follow-ups sent while it works: delivered only if the text shows up in a LATER model request
//   lock      a probe types into the composer every 2 s while it works: a lock is a stretch over 2 s in which typing is refused
//   netcut    the model API answers 503 from 90 s to 120 s: pass = finishes with no help
//   kill      the app is killed (SIGKILL) at 90 s and relaunched: pass = the turn resumes by itself and finishes; partial = needed a manual
//             continue (a new message) or lost work; fail = neither
//   restart   a normal quit at 90 s and relaunch: same scale
import { execFileSync } from "node:child_process";
import {
	cpSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { Cdp, type Launched, launch, pageTarget } from "./lib";
import { type Decision, startScriptedModel } from "./scripted-model";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		mode: { type: "string", default: "off" },
		scenarios: { type: "string", default: "delivery,lock,netcut,kill,restart" },
		"work-s": { type: "string", default: "150" },
		"kill-s": { type: "string", default: "90" },
		port: { type: "string", default: "49400" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const on = values.mode !== "off";
const KILL_S = Number(values["kill-s"]);
const WORK_MS = Number(values["work-s"]) * 1000;
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	cookie: string;
};
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"], textarea[placeholder^="Message"], textarea')`;
const START = "WORK-START please do the long job";
const FINISHED = "WORK-FINISHED";
const root = join(out, `reliability-${values.mode}`);
const home = join(root, "home");
const repo = join(home, "code", "proof-app");
const baseProfile = join(root, "profile-base");
const gitEnv = {
	...process.env,
	HOME: home,
	GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
	GIT_AUTHOR_NAME: "Proof",
	GIT_AUTHOR_EMAIL: "proof@example.com",
	GIT_COMMITTER_NAME: "Proof",
	GIT_COMMITTER_EMAIL: "proof@example.com",
};
const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, env: gitEnv, encoding: "utf8" }).trim();

async function waitFor(c: Cdp, expression: string, timeoutMs = 30_000) {
	const end = Date.now() + timeoutMs;
	for (;;) {
		try {
			if (await c.eval<boolean>(`Boolean(${expression})`, false)) return true;
		} catch {
			// navigating
		}
		if (Date.now() > end) return false;
		await delay(50);
	}
}
async function press(
	c: Cdp,
	o: { key: string; code: string; vk: number; modifiers?: number },
) {
	for (const type of ["rawKeyDown", "keyUp"])
		await c.send("Input.dispatchKeyEvent", {
			type,
			key: o.key,
			code: o.code,
			windowsVirtualKeyCode: o.vk,
			modifiers: o.modifiers ?? 0,
		});
}
async function chooseLocal(c: Cdp) {
	await waitFor(c, `document.querySelector('[data-kind=where-it-runs]')`);
	await c.eval(
		`document.querySelector('[data-kind=where-it-runs] button').click()`,
		false,
	);
	await waitFor(
		c,
		`[...document.querySelectorAll('[role=option]')].some(e=>e.textContent.includes('This computer'))`,
	);
	await c.eval(
		`[...document.querySelectorAll('[role=option]')].find(e=>e.textContent.includes('This computer')).click()`,
		false,
	);
	await waitFor(c, `document.querySelector('#session-harness-select')`);
	await c.eval(
		`document.querySelector('#session-harness-select').click()`,
		false,
	);
	await waitFor(
		c,
		`document.querySelector('[data-local-source] [data-model-option]')`,
	);
	await c.eval(
		`document.querySelector('[data-local-source] [data-model-option]').click()`,
		false,
	);
	await waitFor(c, `document.querySelector('[data-kind=local-folder]')`);
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
}
async function sendText(c: Cdp, message: string) {
	const shown = `document.body.innerText.includes(${JSON.stringify(message)})`;
	for (let attempt = 0; attempt < 6; attempt++) {
		await waitFor(c, COMPOSER, 15_000);
		await c.eval(`${COMPOSER}.focus()`, false);
		await c.eval(`${COMPOSER}.select()`, false);
		await c.send("Input.insertText", { text: message });
		await delay(300);
		if ((await c.eval<string>(`${COMPOSER}.value`, false)) !== message)
			continue;
		await press(c, { key: "Enter", code: "Enter", vk: 13 });
		if (await waitFor(c, shown, 3000)) return true;
	}
	return false;
}

// ---- the scripted model: work for WORK_MS, with optional outage ---------------
type Plan = { outage?: [number, number] };
async function newModel(plan: Plan) {
	let t0 = 0;
	const model = await startScriptedModel({
		needles: ["FOLLOW-ONE", "FOLLOW-TWO", "FOLLOW-THREE"],
		decide: ({ at, text, sawToolResult }): Decision => {
			if (!t0 && text.includes("WORK-START")) t0 = at;
			if (plan.outage && t0) {
				const since = at - t0;
				if (since >= plan.outage[0] && since < plan.outage[1])
					return { status: 503 };
			}
			if (!t0) return { text: "Echo" };
			if (at - t0 < WORK_MS)
				return {
					tool: { name: "bash", input: { command: "echo step" } },
					delayMs: 10_000,
				};
			void sawToolResult;
			return { text: FINISHED };
		},
	});
	return { model, started: () => t0 };
}

// ---- profile -----------------------------------------------------------------
let port = Number(values.port);
const launched: Launched[] = [];
function start(profile: string, modelUrl: string) {
	const app = launch({
		profile,
		origin: stack.origin,
		port: port++,
		home,
		modelUrl,
		extraEnv: {
			...(on ? { YTIMESY_LOCAL_FIRST: "*" } : {}),
			YTIMESY_DEV_AUTO_RECOVERY_FILE: join(root, "recovery.txt"),
			YTIMESY_DEV_AUTO_CONFIRM: "1",
			YTIMESY_DEV_HIDE_WINDOW: "1",
		},
	});
	launched.push(app);
	return app;
}
async function attach(app: Launched) {
	const target = await pageTarget(app.port, 90_000, (u) =>
		u.startsWith(stack.origin),
	);
	return Cdp.connect(target.webSocketDebuggerUrl);
}
async function prepareProfile() {
	rmSync(root, { recursive: true, force: true });
	mkdirSync(repo, { recursive: true });
	writeFileSync(join(home, ".gitconfig"), "");
	git(repo, "init", "--quiet", "-b", "main");
	writeFileSync(join(repo, "README.md"), "# proof app\n");
	git(repo, "add", ".");
	git(repo, "commit", "--quiet", "-m", "first");
	const app = start(baseProfile, "http://127.0.0.1:1/v1");
	const c = await attach(app);
	await c.send("Network.setCookie", {
		name: "better-auth.session_token",
		value: stack.cookie,
		url: stack.origin,
		httpOnly: true,
		expires: Math.floor(Date.now() / 1000) + 86400,
	});
	await c.send("Page.navigate", { url: stack.origin });
	await waitFor(c, `document.body.innerText.includes('Continue')`, 60_000);
	await c
		.eval(
			`(() => { const b=[...document.querySelectorAll('button')].find(e=>e.textContent.trim()==='Continue'); if (b) b.click(); })()`,
			false,
		)
		.catch(() => undefined);
	for (let i = 0; ; i++) {
		const st = await c
			.eval<{ paired: boolean }>(`window.ytimesyDesktop.local.status()`)
			.catch(() => ({ paired: false }));
		if (st.paired) break;
		if (i > 120) throw new Error("the app never paired itself");
		await delay(500);
	}
	await c.eval(
		`window.ytimesyDesktop.local.setModelKey('anthropic','sk-ant-proof-key')`,
	);
	await delay(1500);
	await app.quit();
	const file = join(baseProfile, "local-chats.json");
	const saved = JSON.parse(readFileSync(file, "utf8"));
	saved.folders = [repo];
	writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
}

const finishedOnPage = (c: Cdp) =>
	c
		.eval<boolean>(
			`document.body.innerText.includes(${JSON.stringify(FINISHED)})`,
			false,
		)
		.catch(() => false);

async function openChatAndStart(c: Cdp) {
	await waitFor(c, COMPOSER, 60_000);
	await delay(2500);
	if (on)
		for (let i = 0; i < 120; i++) {
			const open = await c
				.eval<boolean>(
					`window.ytimesyDesktop.chats.list().then(r => r.available)`,
				)
				.catch(() => false);
			if (open) break;
			await delay(500);
		}
	await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
	await chooseLocal(c);
	const sent = await sendText(c, START);
	await waitFor(c, `location.pathname.includes('/thread/')`, 30_000);
	return sent;
}

/** One typing probe: the composer takes one character (and it is cleared again). */
async function probeTyping(c: Cdp) {
	try {
		const ok = await c.eval<boolean>(
			`(() => { const t = ${COMPOSER}; if (!t) return false; if (t.disabled || t.readOnly) return false; return true; })()`,
			false,
		);
		if (!ok) return false;
		await c.eval(`${COMPOSER}.focus()`, false);
		await c.send("Input.insertText", { text: "p" });
		const typed = await c.eval<boolean>(
			`(${COMPOSER})?.value?.includes('p') ?? false`,
			false,
		);
		await c.eval(
			`(() => { const t = ${COMPOSER}; if (!t) return; const s = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set; s.call(t,''); t.dispatchEvent(new Event('input',{bubbles:true})); })()`,
			false,
		);
		return typed;
	} catch {
		return false;
	}
}

async function runScenario(name: string) {
	const result: Record<string, unknown> = { scenario: name, mode: values.mode };
	const profile = join(root, `profile-${name}`);
	rmSync(profile, { recursive: true, force: true });
	cpSync(baseProfile, profile, { recursive: true });
	const { model, started } = await newModel(
		name === "netcut" ? { outage: [90_000, 120_000] } : {},
	);
	let app = start(profile, model.url);
	let c = await attach(app);
	try {
		result.sent = await openChatAndStart(c);
		const chatUrl = await c.eval<string>("location.href", false);
		result.chatUrl = chatUrl.replace(/[0-9a-f-]{36}/, "<id>");
		const t0 = Date.now();
		const secs = () => Math.round((Date.now() - t0) / 1000);
		const followUps = ["FOLLOW-ONE", "FOLLOW-TWO", "FOLLOW-THREE"];
		const sentAt: Record<string, number> = {};
		const refused: number[] = [];
		let lastOk = Date.now();
		let longestRefusedMs = 0;
		let killed = false;
		let unresumed = false;
		for (;;) {
			const s = secs();
			if (s > WORK_MS / 1000 + 120) break;
			if (name === "delivery") {
				const idx = Math.floor((s - 10) / 10);
				const text = followUps[idx];
				if (s >= 10 && idx < 3 && text && !sentAt[text]) {
					sentAt[text] = Date.now();
					result.followUpSent ||= {} as Record<string, boolean>;
					(result.followUpSent as Record<string, boolean>)[text] =
						await sendText(c, text);
				}
			}
			if (name === "lock") {
				const typed = await probeTyping(c);
				if (typed) lastOk = Date.now();
				else {
					refused.push(s);
					longestRefusedMs = Math.max(longestRefusedMs, Date.now() - lastOk);
				}
			}
			if ((name === "kill" || name === "restart") && s >= KILL_S && !killed) {
				killed = true;
				const before = model.requests.length;
				result.requestsBeforeKill = before;
				c.close();
				if (name === "kill") app.kill();
				else await app.quit();
				await delay(3000);
				app = start(profile, model.url);
				c = await attach(app);
				await waitFor(c, COMPOSER, 60_000);
				// Open the chat again, as a person would, without sending anything.
				await c.send("Page.navigate", { url: chatUrl });
				await waitFor(c, COMPOSER, 60_000);
			}
			if (
				killed &&
				s > KILL_S + 75 &&
				!(await finishedOnPage(c)) &&
				!unresumed
			) {
				unresumed = true;
				result.noAutoResumeBy = s;
				break;
			}
			if (await finishedOnPage(c)) {
				result.finishedAtS = s;
				break;
			}
			await delay(name === "lock" ? 2000 : 1000);
		}
		result.finished = await finishedOnPage(c);
		// Queued messages start after the turn: give them time to reach the model.
		if (name === "delivery") await delay(30_000);
		result.modelRequests = model.requests.length;
		result.sample = model.requests
			.slice(0, 6)
			.map((r) => `${r.answered}:${r.sawToolResult}:${r.messages}`);
		result.workStartedAt = started();
		if (name === "delivery") {
			const delivered: Record<string, boolean> = {};
			for (const text of followUps) {
				const at = sentAt[text];
				delivered[text] = Boolean(
					at &&
						model.requests.some(
							(r) => r.at > at && (r.seen ?? []).includes(text),
						),
				);
			}
			result.delivered = delivered;
			result.verdict = Object.values(delivered).every(Boolean)
				? "pass"
				: Object.values(delivered).some(Boolean)
					? "partial"
					: "fail";
		}
		if (name === "lock") {
			result.refusedAtS = refused;
			result.longestRefusedMs = longestRefusedMs;
			result.verdict = longestRefusedMs > 2000 ? "lock" : "pass";
		}
		if (name === "netcut") {
			result.status503 = model.requests.filter((r) =>
				(r.answered ?? "").startsWith("status"),
			).length;
			result.verdict = result.finished ? "pass" : "fail";
		}
		if (name === "kill" || name === "restart") {
			// Finished with no help = pass. Otherwise a manual continue is tried.
			if (result.finished) result.verdict = "pass";
			else {
				const before = await finishedOnPage(c);
				void before;
				const ok = await sendText(c, "please continue");
				const end = Date.now() + (WORK_MS + 60_000);
				while (Date.now() < end && !(await finishedOnPage(c)))
					await delay(1000);
				result.manualContinueSent = ok;
				result.pageTail = await c
					.eval<string>(
						`document.body.innerText.replace(/\\s+/g,' ').slice(-400) + ' | stop:' + [...document.querySelectorAll('button')].some((b) => /^stop/i.test((b.getAttribute('aria-label')||b.textContent||'').trim()))`,
						false,
					)
					.catch(() => "?");
				result.verdict = (await finishedOnPage(c)) ? "partial" : "fail";
			}
		}
	} catch (error) {
		result.error = String(error).slice(0, 300);
		result.verdict = "error";
	} finally {
		c.close();
		await app.quit().catch(() => undefined);
		await model.stop();
	}
	return result;
}

const all: Record<string, unknown>[] = [];
try {
	await prepareProfile();
	for (const name of String(values.scenarios).split(",").filter(Boolean)) {
		const r = await runScenario(name);
		all.push(r);
		console.log(`SCENARIO ${JSON.stringify(r)}`);
	}
} finally {
	for (const app of launched) app.kill();
}
writeFileSync(
	join(out, `reliability-${values.mode}.json`),
	JSON.stringify(all, null, 2),
);
process.exit(0);
