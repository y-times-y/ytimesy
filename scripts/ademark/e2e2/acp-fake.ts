// Real-Electron proof that a computer chat runs on an ACP agent (hidden
// window, own ports, CDP screenshots only), with the FAKE agent
// (src/server/jobs/fixtures/fake-acp-agent.mjs): no real Antigravity, Grok or
// Google/xAI service is ever started or called.
//   1. the app is paired with one folder; its Antigravity and Grok Build
//      programs are the fake (YTIMESY_ACP_*_BIN); Grok's fake is "not signed in";
//   2. Settings > This computer shows both as found; "Check" asks the fake for
//      its models and the sign-in state;
//   3. a chat is started on Antigravity (picker rail and model rows), the agent
//      streams, writes a file through the client's fs, runs a command through
//      the client's terminal, asks a permission outside the folder (refused);
//   4. a second turn is stopped mid-stream (cancel reaches the agent);
//   5. the work is committed in the chat's worktree.
//
//   node --import tsx scripts/ademark/e2e2/acp-fake.ts --out <stack out> [--port 49720]
//
// Needs stack.ts running in the same --out, and ADEMARK_APP / ADEMARK_APP_DIR
// for the unpackaged app. It kills only what it started.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { fakeAcpBin } from "../../../src/server/jobs/fixtures/fake-acp";
import { Cdp, type Launched, launch, pageTarget } from "../lib";
import { newChat, press, sendText, waitFor } from "./drive";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "49720" },
		tag: { type: "string", default: "run" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	cookie: string;
	modelUrl: string;
};
const port = Number(values.port);
const work = join(out, `acp-${values.tag}`);
const home = join(work, "home");
const repo = join(work, "code", "app");
const profile = join(work, "profile");
const shots = join(work, "shots");
const results: Record<string, unknown> = {};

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
mkdirSync(repo, { recursive: true });
mkdirSync(home, { recursive: true });
mkdirSync(shots, { recursive: true });
writeFileSync(join(home, ".gitconfig"), "");
git(repo, "init", "--quiet", "-b", "main");
writeFileSync(join(repo, "README.md"), "# proof app\n");
git(repo, "add", ".");
git(repo, "commit", "--quiet", "-m", "first");

// The agents: Antigravity's fake is signed in; Grok Build's fake needs a
// sign-in the person must do at a terminal (nothing to reuse).
const antigravity = fakeAcpBin(["--models=fake-fast,fake-smart"]);
const grok = fakeAcpBin(["--auth=terminal"]);

async function shot(c: Cdp, name: string) {
	const { data } = await c.send<{ data: string }>("Page.captureScreenshot", {
		format: "png",
	});
	writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
}
const launched: Launched[] = [];
const start = () => {
	const app = launch({
		profile,
		origin: stack.origin,
		port,
		home,
		modelUrl: stack.modelUrl,
		extraEnv: {
			YTIMESY_LOCAL_FIRST: "*",
			YTIMESY_DEV_AUTO_RECOVERY_FILE: join(work, "recovery.txt"),
			YTIMESY_DEV_AUTO_CONFIRM: "1",
			YTIMESY_DEV_HIDE_WINDOW: "1",
			// The fake, for both: the real grok on this computer is never started.
			YTIMESY_ACP_ANTIGRAVITY_BIN: antigravity.bin,
			YTIMESY_ACP_GROK_BIN: grok.bin,
		},
	});
	launched.push(app);
	return app;
};
async function attach() {
	const target = await pageTarget(port, 90_000);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Network.enable");
	return c;
}
const status = (c: Cdp) =>
	c.eval<Record<string, any>>(`window.ytimesyDesktop.local.status()`);

try {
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
			const st = await status(c).catch(() => ({ paired: false }));
			if (st.paired) break;
			if (i > 120) throw new Error("the app never paired itself");
			await delay(500);
		}
		await delay(1500);
		await app.quit();
		const file = join(profile, "local-chats.json");
		const saved = JSON.parse(readFileSync(file, "utf8"));
		saved.folders = [repo];
		writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
	}

	start();
	const c = await attach();
	await waitFor(c, `document.querySelector('textarea')`, 60_000);
	await delay(3000);

	// 1. Found by looking along PATH (nothing started), not asked for models yet.
	let st = await status(c);
	results.foundAtStart = st.acp;
	results.providersAtStart = st.providers;
	results.modelsAtStart = st.planModels ?? null;

	// 2. "Check": the fake is asked for its models and sign-in.
	await c.eval(`window.ytimesyDesktop.local.checkClaudeCode()`);
	st = await status(c);
	results.afterCheck = st.acp;
	results.planModels = st.planModels;
	await c.send("Page.navigate", { url: stack.origin });
	await waitFor(c, `document.querySelector('textarea')`, 60_000);
	await delay(1500);
	await press(c, { key: ",", code: "Comma", vk: 188, modifiers: 4 });
	await delay(1500);
	await c.eval(
		`(() => { const b=[...document.querySelectorAll('button,a,[role=tab]')].filter(e=>/^This computer$/.test((e.textContent||'').trim())).pop(); if(b) b.click(); })()`,
		false,
	);
	await waitFor(c, `document.querySelector('[data-kind=local-setup]')`, 20_000);
	await delay(1200);
	results.settingsText = (
		await c.eval<string | null>(
			`document.querySelector('[data-kind=local-setup]')?.innerText?.slice(0, 1500) ?? null`,
		)
	)?.replace(/\n+/g, " | ");
	await shot(c, "1-settings");

	// 3. A chat on Antigravity.
	await c.send("Page.navigate", { url: stack.origin });
	await waitFor(c, `document.querySelector('textarea')`, 60_000);
	await delay(1500);
	await newChat(c);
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
	await delay(2000);
	await c.eval(
		`document.querySelector('#session-harness-select').click()`,
		false,
	);
	await waitFor(c, `document.querySelector('[data-local-source]')`, 20_000);
	await delay(500);
	results.railSources = await c.eval<string[]>(
		`[...document.querySelectorAll('[data-local-source]')].map(e => e.getAttribute('data-local-source') + ': ' + e.innerText.replace(/\\n+/g,' / ').slice(0,120))`,
	);
	await shot(c, "2-picker");
	results.debugStatus = await c.eval(
		`window.ytimesyDesktop.local.status().then(s => ({providers: s.providers, planModels: s.planModels, detected: s.detected}))`,
	);
	results.debugPicker = (
		await c.eval<string>(
			`(document.querySelector('[role=listbox],[role=dialog],[data-radix-popper-content-wrapper]')?.innerText ?? 'none').slice(0, 600)`,
			false,
		)
	).replace(/\n+/g, " | ");
	await c.eval(
		`document.querySelector('button[aria-label="Antigravity"]').click()`,
		false,
	);
	await waitFor(
		c,
		`document.querySelector('[data-local-source="acp-antigravity"] [data-model-option]')`,
		10_000,
	);
	await delay(500);
	await shot(c, "2b-antigravity-models");
	results.antigravityRows = await c.eval<string>(
		`document.querySelector('[data-local-source="acp-antigravity"]').innerText.replace(/\\n+/g,' | ')`,
	);
	// The second model (fake-smart), to see the model option reach the agent.
	await c.eval(
		`document.querySelectorAll('[data-local-source="acp-antigravity"] [data-model-option]')[1].click()`,
		false,
	);
	await waitFor(c, `document.querySelector('[data-kind=local-folder]')`);
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	results.modelButton = await c.eval<string>(
		`document.querySelector('#session-harness-select')?.innerText`,
	);

	results.sent1 = await sendText(c, "write and run and outside please");
	results.turn1Done = await waitFor(
		c,
		`document.body.innerText.includes('Done.')`,
		60_000,
	);
	await delay(2500);
	await shot(c, "3-turn-1");
	results.turn1Text = (
		await c.eval<string>(`document.body.innerText`, false)
	).slice(-1400);

	// 4. A second turn, stopped.
	results.sent2 = await sendText(c, "slow");
	await waitFor(c, `document.body.innerText.includes('tick 3')`, 30_000);
	await shot(c, "4-streaming");
	results.stopClicked = await c.eval<boolean>(
		`(() => { const b = document.querySelector('[aria-label="Stop"]'); if (!b) return false; b.click(); return true; })()`,
		false,
	);
	results.stopSettled = await waitFor(
		c,
		`!document.querySelector('[aria-label="Stop"]')`,
		30_000,
	);
	await delay(1500);
	await shot(c, "5-stopped");

	// 5. What the agent saw, and what is on disk.
	const entries = antigravity.entries();
	results.agentSaw = {
		sessionNew: entries.find((e) => e.in === "session/new")?.message.params.cwd,
		modelSet: entries.find((e) => e.in === "session/set_config_option")?.message
			.params,
		cancel: entries.some((e) => e.in === "session/cancel"),
		terminal: entries.find((e) => e.out === "terminal")?.output?.output,
		permission: entries
			.filter((e) => e.out === "permission-answer")
			.map((e) => [e.file, e.answer.outcome.optionId]),
		prompts: entries.filter((e) => e.in === "prompt").map((e) => e.text),
		envHasSecrets: JSON.stringify(entries).match(/KEY|TOKEN|SECRET/g) ?? [],
	};
	const trees = git(repo, "worktree", "list", "--porcelain")
		.split("\n")
		.filter((l) => l.startsWith("worktree "))
		.map((l) => l.slice(9))
		.filter((d) => d !== repo);
	results.worktree = trees[0];
	if (trees[0]) {
		results.committed = git(
			trees[0],
			"log",
			"-2",
			"--format=%an <%ae> | %cn | %s",
		);
		results.fileInWorktree = git(trees[0], "ls-files", "fake-acp.txt");
	}
	results.fileInUserFolder = git(repo, "ls-files", "fake-acp.txt") !== "";
	c.close();
} catch (error) {
	results.error = String(error);
} finally {
	for (const app of launched) app.kill();
	antigravity.remove();
	grok.remove();
}
console.log(JSON.stringify(results, null, 1));
process.exit(0);
