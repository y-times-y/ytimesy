// Local helper chats (docs/local-helpers.md), the rows no real-model run covered, in the real desktop
// app (hidden window, throwaway profile, ports and database; never your real data) with a SCRIPTED
// model, so they cost no tokens:
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/local-helpers-rows-proof.ts --out <dir> --mode on|off \
//     [--port 19791] [--rows parallel,send,nest,stop,kill,y2]
//
// Needs stack.ts running in the same --out (it serves the page and pairs the app).
//   --mode on   YTIMESY_LOCAL_ONLY=*, the computer's edge is a recording server that refuses everything
//   --mode off  local-first only (YTIMESY_LOCAL_FIRST=*): chats are content-free on the stack's server
// A helper is a chat of the app's own store: the evidence is the page's own bridge (`chats.list()` names
// helpers apart from chats), the helper's transcript (`chats.page`), `pgrep` for the commands the
// helpers run, and the scripted model's request log.
//
// Rows (each a lead turn the scripted model drives, plus the helper turns it starts):
//   parallel  two readers started in one lead turn, both running at the same moment; both report
//   send      a helper sleeps; the lead agent_sends it a message while it runs; the message reaches it
//   nest      a helper is asked to start a helper of its own: the cloud's nesting refusal reaches it
//   stop      the lead waits on a reader that sleeps 117 s; Stop on the lead; no sleep is left and the
//             helper is not running; the chat stays open and answers the next message
//   kill      a helper sleeps 118 s; the app is killed with SIGKILL and started again: the helper is
//             interrupted, nothing runs by itself, the lead answers the next message
//   y2        (mode on) the Super agent reads a helper with its `thread` tool: a helper, not a thread
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { TURN_BOX_PATHS } from "../../src/domain/turn-box-protocol";
import { Cdp, type Launched, launch, pageTarget } from "./lib";
import { startScriptedModel } from "./scripted-model";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		mode: { type: "string", default: "on" },
		port: { type: "string", default: "19791" },
		rows: { type: "string", default: "parallel,send,nest,stop,kill,y2" },
		// Each invocation is one row group with its own setup and its own timeout.
		timeout: { type: "string", default: "900" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const server = values.mode === "server";
const on = values.mode === "on";
const rows = new Set(String(values.rows).split(","));
const port = Number(values.port);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	cookie: string;
};
const work = join(
	out,
	`lhr-${values.mode}-${String(values.rows).replaceAll(",", "+")}`,
);
const home = join(work, "home");
const repo = join(work, "code", "proof-app");
const profile = join(work, "profile");
const shots = join(work, "shots");
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"], textarea[placeholder^="Message"], textarea')`;
const MODEL_ROUTE = "local/anthropic/claude-sonnet-5-5";
const results: Record<string, unknown> = { mode: values.mode };
const launched: Launched[] = [];

const finish = (code: number) => {
	results.modelRequests = model.requests.length;
	try {
		const counts: Record<string, number> = {};
		for (const line of readFileSync(join(work, "helpers-trace.jsonl"), "utf8")
			.split("\n")
			.filter(Boolean))
			counts[JSON.parse(line).event] =
				(counts[JSON.parse(line).event] ?? 0) + 1;
		results.helperTraceEvents = counts;
	} catch {
		// no trace
	}
	writeFileSync(join(shots, "report.json"), JSON.stringify(results, null, 2));
	console.log(JSON.stringify(results, null, 1));
	for (const app of launched) app.kill();
	process.exit(code);
};
// Bounded: past --timeout seconds (default 15 minutes, per row group) it reports what it has and ends.
setTimeout(() => {
	console.error(`[proof] overall timeout (${values.timeout} seconds)`);
	results.timedOut = true;
	finish(2);
}, Number(values.timeout) * 1000).unref?.();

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
rmSync(work, { recursive: true, force: true });
for (const dir of [repo, home, shots]) mkdirSync(dir, { recursive: true });
writeFileSync(join(home, ".gitconfig"), "");
git(repo, "init", "--quiet", "-b", "main");
writeFileSync(join(repo, "README.md"), "# proof app\n");
git(repo, "add", ".");
git(repo, "commit", "--quiet", "-m", "first");

// ---- mode on: the recording server that refuses everything the runner asks of "the server"
const seen = new Map<string, number>();
const recorder = createServer((request, response) => {
	const path = new URL(request.url ?? "/", "http://x").pathname;
	const key = `${request.method} ${path}`;
	seen.set(key, (seen.get(key) ?? 0) + 1);
	request.on("data", () => undefined);
	request.on("end", () => {
		response.writeHead(503, { "content-type": "application/json" });
		response.end("{}");
	});
});
recorder.on("upgrade", (request, socket) => {
	const path = new URL(request.url ?? "/", "http://x").pathname;
	seen.set(`UPGRADE ${path}`, (seen.get(`UPGRADE ${path}`) ?? 0) + 1);
	socket.destroy();
});
await new Promise<void>((done) => recorder.listen(0, "127.0.0.1", done));
const recorderUrl = `http://127.0.0.1:${(recorder.address() as { port: number }).port}`;

// ---- the scripted model: leads are told apart by a needle in the newest user text, helpers by the
// brief tag anywhere in the user text of their request (a steered message becomes the newest text).
const log: { who: string; step: number; call: string; result: string }[] = [];
let helperIdForY2 = "";
const agentId = (text: string) =>
	/"(?:id|label)"\s*:\s*"(\d+(?:\.\d+)*)"/.exec(text)?.[1] ??
	/\b(\d+\.\d+)\b/.exec(text)?.[1] ??
	"1.1";
const call = (name: string, input: unknown) => ({
	tool: { name, input },
	delayMs: 0,
});
const model = await startScriptedModel({
	decide: ({
		text,
		toolsSince = 0,
		totalTools = 0,
		lastToolResult = "",
		allUserText = "",
	}) => {
		const note = (who: string, call: string) =>
			log.push({
				who,
				step: toolsSince,
				call,
				result: lastToolResult.slice(0, 400),
			});
		// ---- helpers
		if (
			allUserText.includes("ALPHA-BRIEF") ||
			allUserText.includes("BETA-BRIEF")
		) {
			const who = allUserText.includes("ALPHA-BRIEF") ? "Alpha" : "Beta";
			if (totalTools === 0) return call("bash", { command: "sleep 9" });
			return { text: `${who.toUpperCase()}-OK` };
		}
		if (allUserText.includes("SLOW-BRIEF")) {
			if (totalTools === 0) return call("bash", { command: "sleep 30" });
			note("Slow", "text");
			return {
				text: allUserText.includes("PINEAPPLE")
					? "SLOW-DONE PINEAPPLE"
					: "SLOW-DONE",
			};
		}
		if (allUserText.includes("NESTER-BRIEF")) {
			if (totalTools === 0)
				return call("agent", {
					role: "writer",
					title: "Inner",
					brief: "INNER-BRIEF create x.txt",
				});
			note("Nester", "text");
			return { text: `NESTER-SAYS:${lastToolResult.slice(0, 300)}` };
		}
		if (allUserText.includes("SLEEPER-BRIEF")) {
			if (totalTools === 0) return call("bash", { command: "sleep 117" });
			return { text: "SLEPT" };
		}
		if (allUserText.includes("DOOMED-BRIEF")) {
			if (totalTools === 0) return call("bash", { command: "sleep 118" });
			return { text: "DOOMED" };
		}
		// ---- leads
		if (text.includes("RUN-PARALLEL")) {
			if (toolsSince === 0)
				return call("agent", {
					role: "researcher",
					title: "Alpha",
					brief: "ALPHA-BRIEF reply with exactly ALPHA-OK",
				});
			if (toolsSince === 1)
				return call("agent", {
					role: "researcher",
					title: "Beta",
					brief: "BETA-BRIEF reply with exactly BETA-OK",
				});
			return { text: "STARTED-BOTH" };
		}
		if (text.includes("RUN-SEND")) {
			if (toolsSince === 0)
				return call("agent", {
					role: "researcher",
					title: "Slow",
					brief: "SLOW-BRIEF run sleep 30 then reply SLOW-DONE",
				});
			if (toolsSince === 1) {
				note("lead", "agent_send");
				return call("agent_send", {
					id: agentId(lastToolResult),
					message: "PINEAPPLE please add this word to your reply",
					mode: "steer",
				});
			}
			note("lead", "text");
			return { text: "SENT" };
		}
		if (text.includes("RUN-NEST")) {
			if (toolsSince === 0)
				return call("agent", {
					role: "researcher",
					title: "Nester",
					brief: "NESTER-BRIEF start a helper of your own",
				});
			return { text: "NEST-STARTED" };
		}
		if (text.includes("RUN-STOP")) {
			if (toolsSince === 0)
				return call("agent", {
					role: "researcher",
					title: "Sleeper",
					brief: "SLEEPER-BRIEF sleep a long time",
					wait: true,
				});
			return { text: "STOP-LEAD-DONE" };
		}
		if (text.includes("RUN-KILL")) {
			if (toolsSince === 0)
				return call("agent", {
					role: "researcher",
					title: "Doomed",
					brief: "DOOMED-BRIEF sleep a long time",
				});
			return { text: "KILL-STARTED" };
		}
		if (text.includes("Y2-READ")) {
			if (toolsSince === 0) return call("threads", {});
			if (toolsSince === 1) {
				note("y2", "thread");
				return call("thread", { id: helperIdForY2 || "none" });
			}
			note("y2", "text");
			return { text: `Y2-SAW:${lastToolResult.slice(0, 300)}` };
		}
		return undefined;
	},
});

async function waitFor(c: Cdp, expression: string, timeoutMs = 30_000) {
	const end = Date.now() + timeoutMs;
	for (;;) {
		try {
			if (await c.eval<boolean>(`Boolean(${expression})`, false)) return true;
		} catch {
			// navigating
		}
		if (Date.now() > end) return false;
		await delay(80);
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
	console.error(`[proof] send: ${message.slice(0, 40)}`);
	const shown = `document.body.innerText.includes(${JSON.stringify(message)})`;
	for (let attempt = 0; attempt < 8; attempt++) {
		try {
			await waitFor(c, COMPOSER, 15_000);
			await c.eval(`${COMPOSER}?.focus()`, false);
			if ((await c.eval<string>(`${COMPOSER}?.value`, false)) !== message) {
				await c.eval(`${COMPOSER}?.select()`, false);
				await c.send("Input.insertText", { text: message });
				await delay(300);
				if ((await c.eval<string>(`${COMPOSER}?.value`, false)) !== message)
					continue;
			}
			await c.eval(`${COMPOSER}?.focus()`, false);
			await press(c, { key: "Enter", code: "Enter", vk: 13 });
			if (await waitFor(c, shown, 3000)) return true;
		} catch {
			await delay(500);
		}
	}
	return false;
}
async function shot(c: Cdp, name: string) {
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
async function attach() {
	const target = await pageTarget(port, 90_000, (u) =>
		u.startsWith(stack.origin),
	);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Network.enable");
	return c;
}
for (const event of ["uncaughtException", "unhandledRejection"] as const)
	process.on(event, (error) => {
		console.error(`[proof] ${event}:`, error);
		results.crash = String(error).slice(0, 300);
		finish(1);
	});
const start = () => {
	const app = launch({
		profile,
		origin: stack.origin,
		port,
		home,
		modelUrl: model.url,
		extraEnv: {
			// --mode server: neither flag; the chat and its helpers are the server's (regression).
			...(server ? {} : { YTIMESY_LOCAL_FIRST: "*" }),
			...(on ? { YTIMESY_LOCAL_ONLY: "*" } : {}),
			YTIMESY_DEV_AUTO_RECOVERY_FILE: join(work, "recovery.txt"),
			YTIMESY_DEV_AUTO_CONFIRM: "1",
			YTIMESY_DEBUG_HELPERS: join(work, "helpers-trace.jsonl"),
			YTIMESY_DEV_HIDE_WINDOW: "1",
		},
	});
	launched.push(app);
	return app;
};
type Helper = {
	id: string;
	parentId: string;
	role: string;
	title: string;
	taskState: string;
	interrupted: boolean;
};
const listed = (c: Cdp) =>
	c.eval<{
		chats: { id: string; role?: string; title?: string }[];
		helpers: Helper[];
	}>(
		`window.ytimesyDesktop.chats.list().then(l => ({ chats: (l.chats || []).map(e => ({ id: e.id, role: e.role, title: e.title })), helpers: (l.helpers || []).map(h => ({ id: h.id, parentId: h.parentId, role: h.role, title: h.title, taskState: h.taskState, interrupted: h.interrupted })) }))`,
	);
const helperText = (c: Cdp, chatId: string) =>
	c.eval<string>(
		`window.ytimesyDesktop.chats.page({ chatId: ${JSON.stringify(chatId)} }).then(p => JSON.stringify((p.items || []).map(i => i.text || i.message || i.command || i.output || '')).slice(0, 30000))`,
	);
const pgrep = (needle: string) => {
	try {
		return execFileSync("pgrep", ["-f", needle], { encoding: "utf8" })
			.split("\n")
			.filter(Boolean).length;
	} catch {
		return 0;
	}
};
// Helpers are named research-N by the app, so a row finds its own by role (researcher) among the
// helpers that did not exist when the row started, oldest first. `knownIds` is that snapshot.
let knownIds = new Set<string>();
const snapshot = async (c: Cdp) => {
	knownIds = new Set((await listed(c)).helpers.map((h) => h.id));
};
const fresh = (helpers: Helper[]) =>
	helpers.filter((h) => h.role === "researcher" && !knownIds.has(h.id));
const isRunning = (h?: Helper) =>
	!!h && (h.taskState === "running" || h.taskState === "working");
const state = (h?: Helper) =>
	h ? `${h.role}:${h.taskState}${h.interrupted ? ":interrupted" : ""}` : "none";
const poll = async <T>(
	read: () => Promise<T>,
	done: (value: T) => boolean,
	ms: number,
	every = 500,
): Promise<{ value: T; ok: boolean }> => {
	const end = Date.now() + ms;
	let value = await read();
	while (!done(value) && Date.now() < end) {
		await delay(every);
		value = await read().catch(() => value);
	}
	return { value, ok: done(value) };
};

try {
	// ---- profile: pair with the stack, key, folder ---------------------------------------
	{
		const app = start();
		const c = await attach();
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
		const file = join(profile, "local-chats.json");
		const saved = JSON.parse(readFileSync(file, "utf8"));
		saved.folders = [repo];
		if (on) {
			const repoint = (value: unknown): void => {
				if (!value || typeof value !== "object") return;
				for (const [key, inner] of Object.entries(value)) {
					if (key === "edgeUrl" && typeof inner === "string")
						(value as Record<string, unknown>)[key] = recorderUrl;
					else repoint(inner);
				}
			};
			repoint(saved);
		}
		writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
	}
	seen.clear();

	// ---- a lead chat on this computer ----------------------------------------------------
	let app = start();
	let c = await attach();
	await waitFor(c, COMPOSER, 60_000);
	await delay(2500);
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
	let leadId = "";
	let first = true;
	const lead = async (message: string) => {
		const sent = await sendText(c, message);
		if (first) {
			await waitFor(c, `location.pathname.includes('/thread/')`, 20_000);
			const url = await c.eval<string>("location.href", false);
			leadId = url.split("/thread/")[1]?.split(/[?#]/)[0] ?? "";
			results.leadChatId = leadId;
			first = false;
		}
		return sent;
	};
	const pageHas = (text: string, ms: number) =>
		waitFor(c, `document.body.innerText.includes(${JSON.stringify(text)})`, ms);

	// ---- 1. two helpers in parallel ------------------------------------------------------
	if (rows.has("parallel")) {
		await snapshot(c);
		results.parallelSent = await lead("RUN-PARALLEL start two helpers");
		let bothRunning = false;
		const seenStates: string[] = [];
		const end = Date.now() + 90_000;
		while (Date.now() < end) {
			const l = await listed(c).catch(() => null);
			if (l) {
				const [a, b] = fresh(l.helpers);
				seenStates.push(`${state(a)}|${state(b)}`);
				if (a && b && isRunning(a) && isRunning(b)) bothRunning = true;
				if (a && b && !isRunning(a) && !isRunning(b)) break;
			}
			await delay(500);
		}
		results.parallelBothRunningAtOnce = bothRunning;
		results.parallelStateTrace = [...new Set(seenStates)].slice(0, 12);
		results.parallelReportsInChat = await pageHas("ALPHA-OK", 40_000);
		results.parallelBetaReport = await pageHas("BETA-OK", 40_000);
		if (!results.parallelBetaReport) {
			// Both reports should reach the lead; wait longer and say which one is missing.
			results.parallelLateBetaReport = await pageHas("BETA-OK", 40_000);
			results.parallelLateAlphaReport = await pageHas("ALPHA-OK", 5_000);
		}
		// Did the lead's MODEL receive each report, whether or not the page shows it as a message?
		results.parallelModelSaw = Object.fromEntries(
			["ALPHA-OK", "BETA-OK"].map((needle) => [
				needle,
				model.requests.some(
					(r) =>
						(r.allUserText ?? "").includes("RUN-PARALLEL") &&
						!(r.allUserText ?? "").includes("-BRIEF") &&
						(r.allUserText ?? "").includes(needle),
				),
			]),
		);
		results.parallelLeadItems = await helperText(c, leadId).catch(() => "");
		results.parallelPageTail = (
			await c.eval<string>("document.body.innerText", false)
		).slice(-900);
		// Judged by the STORED items (the chat's own page list), live and after a reload.
		const stored = async () =>
			c.eval<string[]>(
				`window.ytimesyDesktop.chats.page({ chatId: ${JSON.stringify(leadId)} }).then(p => (p.items || []).filter(i => i.kind === 'userMessage' && /^Agent \\S+ \\(researcher\\) finished/.test(i.text || '')).map(i => (i.id || '') + ' | ' + (i.text || '').slice(0, 20) + ' | ' + ((i.text || '').match(/ALPHA-OK|BETA-OK/) || [''])[0]))`,
			);
		results.parallelStoredLive = await stored().catch((e) => [String(e)]);
		await c.send("Page.reload");
		await waitFor(c, `window.ytimesyDesktop?.chats`, 60_000);
		await delay(3000);
		results.parallelStoredAfterReload = await stored().catch((e) => [
			String(e),
		]);
		results.parallelBothStored =
			(results.parallelStoredAfterReload as string[]).length === 2 &&
			/ALPHA-OK|BETA-OK/.test(String(results.parallelStoredAfterReload));
		const l = await listed(c);
		results.parallelHelpers = l.helpers.map(state);
		results.parallelChatsHoldNoHelper = !l.chats.some((e) =>
			l.helpers.some((h) => h.id === e.id),
		);
		await shot(c, "1-parallel");
	}

	// ---- 2. agent_send to a running helper -----------------------------------------------
	if (rows.has("send")) {
		await snapshot(c);
		results.sendSent = await lead(
			"RUN-SEND start a slow helper and message it",
		);
		results.sendLeadSaid = await pageHas("SENT", 90_000);
		const done = await poll(
			async () => fresh((await listed(c)).helpers)[0],
			(h) => !!h && !isRunning(h),
			90_000,
		);
		results.sendHelperState = state(done.value);
		const text = done.value ? await helperText(c, done.value.id) : "";
		results.sendMessageReachedHelper = /PINEAPPLE/.test(text);
		results.sendHelperText = text.slice(0, 500);
		results.sendHelperModelSawIt = model.requests.some(
			(r) =>
				/SLOW-BRIEF/.test(r.allUserText ?? "") &&
				/PINEAPPLE/.test(r.allUserText ?? ""),
		);
		results.sendLog = log.filter((e) => e.who === "lead" || e.who === "Slow");
		await shot(c, "2-send");
	}

	// ---- 3. the nesting limit ------------------------------------------------------------
	if (rows.has("nest")) {
		await snapshot(c);
		results.nestSent = await lead(
			"RUN-NEST start a helper that starts a helper",
		);
		const done = await poll(
			async () => fresh((await listed(c)).helpers)[0],
			(h) => !!h && !isRunning(h),
			90_000,
		);
		results.nestHelperState = state(done.value);
		const text = done.value ? await helperText(c, done.value.id) : "";
		results.nestHelperText = text.slice(0, 700);
		results.nestRefusalReachedHelper = /NESTER-SAYS:/.test(text);
		results.nestLog = log.filter((e) => e.who === "Nester");
		const l = await listed(c);
		results.nestInnerStarted = fresh(l.helpers).length > 1;
		await shot(c, "3-nest");
	}

	// ---- 4. Stop on the lead cascades to its helper --------------------------------------
	if (rows.has("stop")) {
		await snapshot(c);
		results.stopSent = await lead("RUN-STOP start a sleeping helper and wait");
		results.stopSleeperStarted = await (async () => {
			for (let i = 0; i < 90; i++) {
				if (pgrep("sleep 117")) return true;
				await delay(1000);
			}
			return false;
		})();
		await shot(c, "4a-lead-waiting");
		// The window's own Stop: the page's Stop button when it shows, else the bridge call it makes.
		results.stopButtonClicked = await c.eval<boolean>(
			`(() => { const b = document.querySelector('button[aria-label="Stop"]'); if (!b) return false; b.click(); return true; })()`,
			false,
		);
		if (!results.stopButtonClicked)
			results.stopBridge = await c.eval(
				`window.ytimesyDesktop.chats.stop({ chatId: ${JSON.stringify(leadId)} })`,
			);
		await delay(15_000);
		results.stopSleepersAfter = pgrep("sleep 117");
		const l = await listed(c);
		const sleeper = fresh(l.helpers)[0];
		results.stopHelperState = state(sleeper);
		results.stopHelperNotRunning = !!sleeper && !isRunning(sleeper);
		await shot(c, "4b-after-stop");
		results.stopLeadAnswersNext = await (async () => {
			await sendText(c, "STOPCHECK are you still there");
			return pageHas("Echo: STOPCHECK", 40_000);
		})();
	}

	// ---- 5. the app killed mid-helper, started again -------------------------------------
	if (rows.has("kill")) {
		await snapshot(c);
		results.killSent = await lead("RUN-KILL start a helper that sleeps");
		results.killSleeperStarted = await (async () => {
			for (let i = 0; i < 90; i++) {
				if (pgrep("sleep 118")) return true;
				await delay(1000);
			}
			return false;
		})();
		results.killHelpersBefore = (await listed(c)).helpers.map(state);
		const requestsBefore = model.requests.length;
		app.kill();
		c.close();
		await delay(3000);
		// The sleep the dead app's shell left is the proof's own: stop it so a "nothing runs" count is honest.
		try {
			execFileSync("pkill", ["-f", "sleep 118"]);
		} catch {
			// none left
		}
		app = start();
		c = await attach();
		await waitFor(c, `window.ytimesyDesktop?.chats`, 60_000);
		await delay(8000);
		const after = await poll(
			async () => (await listed(c)).helpers,
			(helpers) => helpers.length > 0,
			40_000,
			1000,
		);
		const doomed = fresh(after.value)[0];
		results.killHelperAfter = state(doomed);
		results.killHelperInterrupted = !!doomed?.interrupted;
		await delay(20_000);
		results.killSleepersAfter = pgrep("sleep 118");
		results.killNoModelCallByItself = model.requests.length === requestsBefore;
		results.killModelCallsBeforeAfter = [requestsBefore, model.requests.length];
		await c.send("Page.navigate", { url: `${stack.origin}/` });
		await waitFor(c, `document.body.innerText.length > 50`, 60_000);
		await delay(4000);
		const rowOf = `[...document.querySelectorAll('.sidebar-chat-row')].find(r => r.querySelector('.sidebar-chat-title')?.textContent.includes('RUN-PARALLEL') || r.querySelector('.sidebar-chat-title')?.textContent.includes('RUN-SEND') || r.querySelector('.sidebar-chat-title')?.textContent.includes('RUN-NEST') || r.querySelector('.sidebar-chat-title')?.textContent.includes('RUN-STOP') || r.querySelector('.sidebar-chat-title')?.textContent.includes('RUN-KILL'))?.querySelector('button.sidebar-chat')`;
		results.killRowFound = await waitFor(c, `Boolean(${rowOf})`, 30_000);
		if (results.killRowFound) await c.eval(`(${rowOf})?.click()`, false);
		else {
			// The sidebar did not list the lead (its title is not settled yet): open it by its address.
			await c.send("Page.navigate", {
				url: `${stack.origin}/thread/${leadId}`,
			});
			await waitFor(c, COMPOSER, 60_000);
		}
		await delay(3000);
		await shot(c, "5-afterkill");
		results.killLeadAnswersNext = await (async () => {
			await sendText(c, "KILLCHECK are you still there");
			return pageHas("Echo: KILLCHECK", 40_000);
		})();
	}

	// ---- 6. the Super agent reads a helper as a helper (flag on) -------------------------
	if (rows.has("y2") && on) {
		let l0 = await listed(c);
		if (!l0.helpers.length) {
			// Own setup: start a helper (RUN-PARALLEL starts two quick readers) and wait for it to be listed.
			await lead("RUN-PARALLEL start two helpers");
			await poll(
				async () => (await listed(c)).helpers,
				(h) => h.length > 0,
				60_000,
				1000,
			);
			l0 = await listed(c);
		}
		const alpha =
			l0.helpers.find((h) => h.role === "researcher") ?? l0.helpers[0];
		helperIdForY2 = alpha?.id ?? "";
		results.y2HelperId = helperIdForY2;
		const added = (await c.eval(
			`window.ytimesyDesktop.chats.addProject({ folder: ${JSON.stringify(repo)} })`,
		)) as { id: string; y2ChatId: string } | null;
		results.y2Project = added
			? { id: added.id, y2ChatId: added.y2ChatId }
			: null;
		if (added) {
			await c.eval(
				`window.ytimesyDesktop.chats.send(${JSON.stringify({
					chatId: added.y2ChatId,
					newChat: { projectId: added.id, folder: repo },
					text: "Y2-READ what are the helpers doing",
					modelId: MODEL_ROUTE,
					clientTurnId: crypto.randomUUID(),
					messageId: crypto.randomUUID(),
				})})`,
			);
			const answered = await poll(
				async () =>
					c.eval<string>(
						`window.ytimesyDesktop.chats.page({ chatId: ${JSON.stringify(added.y2ChatId)} }).then(p => JSON.stringify((p.items || []).map(i => i.text || i.message || i.output || '')).slice(0, 4000))`,
					),
				(text) => /Y2-SAW/.test(text),
				60_000,
				1000,
			);
			results.y2Answered = answered.ok;
			results.y2ToolLog = log.filter((e) => e.who === "y2");
			const l = await listed(c);
			results.y2ChatsHoldNoHelper = !l.chats.some((e) =>
				l.helpers.some((h) => h.id === e.id),
			);
		}
		await shot(c, "6-y2");
	}

	results.finalHelpers = (await listed(c)).helpers.map(
		(h) => `${h.title}:${state(h)}`,
	);
	if (on) {
		const presence = new Set([
			TURN_BOX_PATHS.deviceRegister,
			TURN_BOX_PATHS.deviceClaim,
			TURN_BOX_PATHS.deviceLocalFirst,
			"/box/v1/device/hub",
		]);
		results.serverCalls = Object.fromEntries(seen);
		results.serverCallsOtherThanPresence = [...seen.keys()].filter(
			(k) => ![...presence].some((p) => k.endsWith(p)),
		);
	}
	finish(0);
} catch (error) {
	results.failure = String(error).slice(0, 400);
	finish(1);
}
