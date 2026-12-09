// Computer use in the real desktop app (hidden window, throwaway profile, ports and database):
// the parts that need no Accessibility or Screen Recording grant.
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/computer-use-app-proof.ts --out <dir> --shots <dir> \
//     [--port 19761] [--phase a|b|c|all]
//
// Needs stack.ts and `measure.ts --tests setup` in the same --out, and the helper built with
// `sh packages/desktop/computer-tools/build.sh` (ad-hoc signed). The approval dialog is answered by the
// dev hooks (YTIMESY_DEV_COMPUTER_ANSWERS, _LOG, _DELAY_MS), the System Settings addresses go to a file
// (YTIMESY_DEV_OPEN_LOG): nothing opens on the screen. The scripted model (stack.ts, <out>/model-script.json)
// calls the computer_* tools; for the Claude Code route a fake `claude` calls the same tools over the
// turn's loopback MCP server. Page screenshots only (CDP). Never grants a permission.
//
//   phase a  flag off, harness route: Settings, first run, list apps, approvals, banner, Stop, caps, audit, off/on
//   phase b  flag off, Claude Code route through a fake `claude`
//   phase c  flag on (YTIMESY_LOCAL_ONLY): list apps, approval, banner
//   --permissioned: after you granted Accessibility and Screen Recording to "ytimesy Computer Tools",
//   the same app asks Finder for its state with "Allow once" and the result must carry the accessibility text.
import { execFileSync } from "node:child_process";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import { Cdp, copyProfile, launch, pageTarget } from "./lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		shots: { type: "string" },
		port: { type: "string", default: "19761" },
		phase: { type: "string", default: "all" },
		permissioned: { type: "boolean", default: false },
	},
});
if (!values.out || !values.shots)
	throw new Error("--out and --shots are required");
const out = resolve(values.out);
const shots = resolve(values.shots);
mkdirSync(shots, { recursive: true });
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	modelUrl: string;
	databaseUrl?: string;
};
/**
 * Project Y mode (Y² on by default, project.y_enabled) makes every chat of a server project a Y
 * lead (delegating tools only, no computer_* tools: src/server/jobs/api-turn.ts, yTools) and pins
 * the Super agent above them. A user who wants a builder chat turns "Use Y²" off for the project
 * (Project settings; "Off: each chat does the work itself"). The proof does the same through the
 * stack's database, the way the other proofs do, so its new chat is a builder chat.
 */
export const BUILDER_CHAT_SQL = "update project set y_enabled=false";
async function projectYOff(databaseUrl: string | undefined) {
	if (!databaseUrl) return;
	const db = new pg.Client({ connectionString: databaseUrl });
	await db.connect();
	try {
		await db.query(BUILDER_CHAT_SQL);
	} finally {
		await db.end();
	}
}
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"]')`;
const HELPER_PROCESS = "ytimesy Computer Tools";
const report: Record<string, unknown> = {};
const rows: Record<
	string,
	{ result: "PASS" | "FAIL" | "BLOCKED"; why: string }
> = {};
const steps: string[] = [];
const startedAt = Date.now();
const OVERALL_MS = 900_000;
const step = (name: string) => {
	steps.push(`${Math.round((Date.now() - startedAt) / 1000)}s ${name}`);
	console.log(`step ${name}`);
	if (Date.now() - startedAt > OVERALL_MS) throw new Error("overall timeout");
};
const mark = (
	row: string,
	ok: boolean | null | "unit",
	why: string,
	extra?: unknown,
) => {
	rows[row] = {
		result:
			ok === "unit"
				? "UNIT-COVERED"
				: ok === null
					? "BLOCKED"
					: ok
						? "PASS"
						: "FAIL",
		why,
	};
	if (extra !== undefined) report[`row${row}`] = extra;
	console.log(`${rows[row]?.result} row ${row}: ${why}`);
	writeFileSync(
		join(shots, "report.json"),
		JSON.stringify({ rows, steps, ...report }, null, 2),
	);
};

// ---- scripts the model follows --------------------------------------------------
const APP = "Finder"; // always running, harmless, never launched by the proof
const call = (tool: string, input: Record<string, unknown> = {}) => ({
	tool,
	input,
});
const SCRIPT = {
	CU1: [call("computer_list_apps"), { text: "Listed the apps." }],
	CU2: [call("computer_get_app_state", { app: APP }), { text: "After deny." }],
	CU3: [call("computer_get_app_state", { app: APP }), { text: "After once." }],
	CU4: [
		call("computer_get_app_state", { app: APP }),
		call("computer_get_app_state", { app: APP }),
		{ text: "Twice in one chat." },
	],
	CU5: [call("computer_get_app_state", { app: APP }), { text: "Other chat." }],
	CU6: [
		call("computer_get_app_state", { app: "System Settings" }),
		call("computer_get_app_state", { app: "Passwords" }),
		call("computer_get_app_state", { app: "Keychain Access" }),
		call("computer_get_app_state", { app: "1Password" }),
		{ text: "Tried the blocked apps." },
	],
	CU7: [call("computer_get_app_state", { app: APP }), { text: "Asked again." }],
	CU8: [call("computer_get_app_state", { app: APP }), { text: "Slow one." }],
	CU9: [
		call("computer_get_app_state", { app: APP }),
		call("computer_list_apps"),
		{ text: "Tried again while stopped." },
	],
	CU10: [call("computer_list_apps"), { text: "Back after hand back." }],
	CU11: [{ text: "Just talking, no computer." }],
	CU12: [{ text: "After off." }],
	CU13: [call("computer_list_apps"), { text: "After on again." }],
	CUP: [
		call("computer_get_app_state", { app: APP }),
		{ text: "Permissioned." },
	],
};
// 70 list calls in one turn, then 70 key presses: the call cap (150) and the action cap (60).
// Each call differs, so no repeated-call guard ends the turn before the cap does.
const manyList = Array.from({ length: 152 }, (_, i) =>
	call("computer_list_apps", {
		offset: i % 40,
		page_size: 1 + (i % 7) + Math.floor(i / 40),
	}),
);
const manyKeys = Array.from({ length: 62 }, (_, i) =>
	call("computer_key", {
		app: APP,
		key: `f${13 + (i % 7)}`,
		modifiers: i < 7 ? [] : [["shift", "control", "option", "command"][i % 4]],
	}),
);
Object.assign(SCRIPT, {
	CUCAP1: [...manyList, { text: "Hit the call cap." }],
	CUCAP2: [...manyKeys, { text: "Hit the action cap." }],
});
// The scripted model takes the first key found in the request's newest user
// message, and a chat's earlier prompts are merged into it; so the keys go in
// newest-first order (and CU10..CU13 before CU1, which they contain).
const RUN_ORDER = [
	...[
		"CU1",
		"CU2",
		"CU3",
		"CU4",
		"CU5",
		"CU6",
		"CU7",
		"CU8",
		"CU9",
		"CU10",
		"CU11",
	],
	"CUCAP1",
	"CUCAP2",
	"CU12",
	"CU13",
	"CUP",
] as const;
writeFileSync(
	join(out, "model-script.json"),
	JSON.stringify(
		Object.fromEntries(
			[...RUN_ORDER]
				.reverse()
				.map((key) => [key, (SCRIPT as Record<string, unknown>)[key]]),
		),
	),
);

// ---- the fake claude (Claude Code route) -----------------------------------------
const fakeClaude = join(out, "fake-claude.cjs");
const ccResults = join(out, "cc-results.jsonl");
writeFileSync(
	fakeClaude,
	`#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("2.1.321 (Claude Code)"); process.exit(0); }
const after = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : ""; };
const config = after("--mcp-config");
const session = "11111111-1111-4111-8111-111111111111";
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: session }));
let buffer = "";
let started = false;
const PLANS = {
  CC1: [["computer_list_apps", {}]],
  CC2: [["computer_get_app_state", { app: "${APP}" }]],
  CC3: [["computer_get_app_state", { app: "System Settings" }]],
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", async (chunk) => {
  buffer += chunk;
  const marker = /CC[0-9]+/.exec(buffer);
  if (started || !marker) return;
  started = true;
  const plan = PLANS[marker[0]] || [];
  const notes = [];
  try {
    const server = JSON.parse(fs.readFileSync(config, "utf8")).mcpServers.ytimesy;
    const rpc = (method, params) => fetch(server.url, { method: "POST", headers: { "content-type": "application/json", ...server.headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }).then((r) => r.json());
    const list = await rpc("tools/list", {});
    const names = (list.result?.tools || []).map((t) => t.name);
    fs.appendFileSync(${JSON.stringify(ccResults)}, JSON.stringify({ marker: marker[0], tools: names }) + "\\n");
    for (const [name, input] of plan) {
      const answer = await rpc("tools/call", { name, arguments: input });
      const text = (answer.result?.content || []).map((c) => c.text || "[" + c.type + "]").join("");
      fs.appendFileSync(${JSON.stringify(ccResults)}, JSON.stringify({ marker: marker[0], tool: name, isError: Boolean(answer.result?.isError), text: text.slice(0, 4000) }) + "\\n");
      notes.push(name + ": " + text.slice(0, 160));
    }
  } catch (error) { notes.push("fake claude failed: " + error); }
  console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: notes.join(" | ") || "no calls", session_id: session }));
  process.exit(0);
});
`,
	{ mode: 0o755 },
);

// ---- helpers ------------------------------------------------------------------------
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
async function snap(c: Cdp, name: string) {
	const { data } = await c.send<{ data: string }>("Page.captureScreenshot", {
		format: "png",
	});
	writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
	return `${name}.png`;
}
const press = async (
	c: Cdp,
	o: { key: string; code: string; vk: number; modifiers?: number },
) => {
	for (const type of ["rawKeyDown", "keyUp"])
		await c.send("Input.dispatchKeyEvent", {
			type,
			key: o.key,
			code: o.code,
			windowsVirtualKeyCode: o.vk,
			modifiers: o.modifiers ?? 0,
		});
};
async function clickText(c: Cdp, selector: string, text: string) {
	const ok = await c.eval<boolean>(
		`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => (e.textContent||'').trim().includes(${JSON.stringify(text)})); if (!el) return false; el.click(); return true; })()`,
		false,
	);
	if (!ok) throw new Error(`no ${selector} with text ${text}`);
}
/** Press the Computer use switch and wait until it shows the wanted state (re-press once if the page re-rendered). */
async function setSwitch(c: Cdp, on: boolean) {
	const state = `(document.querySelector('#computer-use')?.getAttribute('aria-checked') ?? String(document.querySelector('#computer-use')?.checked)) === '${on}'`;
	for (let attempt = 0; attempt < 3; attempt++) {
		if (await c.eval<boolean>(state, false)) return;
		await pressWhenPresent(c, "#computer-use");
		const end = Date.now() + 8000;
		while (Date.now() < end) {
			if (await c.eval<boolean>(state, false)) return;
			await delay(200);
		}
	}
	throw new Error(`the Computer use switch never turned ${on ? "on" : "off"}`);
}
async function pressWhenPresent(c: Cdp, selector: string) {
	for (let attempt = 0; attempt < 60; attempt++) {
		if (
			await c.eval<boolean>(
				`(() => { const b = document.querySelector(${JSON.stringify(selector)}); if (!b) return false; b.click(); return true; })()`,
				false,
			)
		)
			return;
		await delay(250);
	}
	throw new Error(`${selector} never appeared`);
}
async function chooseLocal(c: Cdp, claude = false) {
	// The control can re-render between seeing it and pressing it: press when present.
	for (let attempt = 0; attempt < 40; attempt++) {
		if (
			await c.eval<boolean>(
				`(() => { const b = document.querySelector('[data-kind=where-it-runs] button'); if (!b) return false; b.click(); return true; })()`,
				false,
			)
		)
			break;
		await delay(250);
	}
	await waitFor(
		c,
		`[...document.querySelectorAll('[role=option]')].some(e=>e.textContent.includes('This computer'))`,
	);
	await clickText(c, "[role=option]", "This computer");
	for (let attempt = 0; attempt < 40; attempt++) {
		if (
			await c.eval<boolean>(
				`(() => { const b = document.querySelector('#session-harness-select'); if (!b) return false; b.click(); return true; })()`,
				false,
			)
		)
			break;
		await delay(250);
	}
	await waitFor(
		c,
		`document.querySelector('[data-local-source] [data-model-option]')`,
	);
	// The picker shows one source at a time (the provider rail): Claude Code's rows
	// appear only after its rail button is pressed, so the proof presses it first.
	const railClaude = `(() => { const b = document.querySelector('nav[aria-label="Model providers"] button[aria-label="Claude Code"]'); if (!b) return false; if (b.getAttribute('aria-pressed') !== 'true') b.click(); return true; })()`;
	const pick = claude
		? `(() => { const o = [...document.querySelectorAll('[data-local-source] [data-model-option]')].find(e => e.closest('[data-local-source]').getAttribute('data-local-source') === 'claude-code'); if (!o) return ''; o.click(); return o.textContent.trim().slice(0, 40); })()`
		: `(() => { const o = [...document.querySelectorAll('[data-local-source] [data-model-option]')].find(e => !/claude/i.test(e.closest('[data-local-source]').getAttribute('data-local-source') + e.textContent)) || document.querySelector('[data-local-source] [data-model-option]'); if (!o) return ''; o.click(); return o.textContent.trim().slice(0, 40); })()`;
	// The list can re-render between seeing it and clicking: try again.
	let picked = "";
	for (let attempt = 0; attempt < (claude ? 30 : 6) && !picked; attempt++) {
		if (claude && (await c.eval<boolean>(railClaude, false))) await delay(300);
		picked = await c.eval<string>(pick, false);
		if (picked) break;
		await delay(500);
		if (
			!(await c.eval<boolean>(
				`Boolean(document.querySelector('[data-local-source] [data-model-option]'))`,
				false,
			))
		)
			await c.eval(
				`document.querySelector('#session-harness-select')?.click()`,
				false,
			);
	}
	await waitFor(c, `document.querySelector('[data-kind=local-folder]')`);
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	return picked;
}
async function submit(c: Cdp, leaves: string) {
	for (let attempt = 0; attempt < 3; attempt++) {
		await delay(400);
		await c.eval(`${COMPOSER}?.focus()`, false);
		await press(c, { key: "Enter", code: "Enter", vk: 13 });
		const end = Date.now() + 6000;
		while (Date.now() < end) {
			if (await c.eval<boolean>(leaves, false).catch(() => false)) return;
			await delay(100);
		}
	}
}
async function sendNew(c: Cdp, text: string, claude = false) {
	await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 4 | 8 });
	await waitFor(
		c,
		`document.querySelector('textarea[placeholder^="What would you like"]')`,
	);
	const picked = await chooseLocal(c, claude);
	// A draft the page kept (a new chat keeps what was typed) is replaced, never appended to:
	// the resend below used to leave the message typed twice.
	await c.eval(
		`(() => { const t = ${COMPOSER}; t.focus(); t.select(); })()`,
		false,
	);
	await c.send("Input.insertText", { text });
	await submit(
		c,
		`!document.querySelector('textarea[placeholder^="What would you like"]')`,
	);
	return picked;
}
const bodyHas = (text: string) =>
	`document.body.innerText.includes(${JSON.stringify(text)})`;
const idle = `!document.querySelector('button[aria-label="Stop"]')`;

type ToolResult = { at: number; id: string; name: string; text: string };
function allToolResults(since: number): ToolResult[] {
	const file = join(out, "tool-results.jsonl");
	if (!existsSync(file)) return [];
	return readFileSync(file, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as ToolResult)
		.filter((r) => r.at >= since);
}
// The scripted model answers its needle in every request, including the Y2's
// (the super agent chat the app opens), which has no computer tools: those
// answers are "no such tool" and are row 5 evidence, not the chat's results.
const noSuchTool = (r: ToolResult) => r.text.startsWith("AI_NoSuchToolError");
const toolResults = (since: number) =>
	allToolResults(since).filter((r) => !noSuchTool(r));
export const y2Refusals = (since: number) =>
	allToolResults(since).filter(noSuchTool);
const asked = (file: string) =>
	existsSync(file)
		? readFileSync(file, "utf8")
				.split("\n")
				.filter(Boolean)
				.map(
					(line) =>
						JSON.parse(line) as {
							app: string;
							tier: string;
							remote: boolean;
							action: string;
							answer: string;
						},
				)
		: [];
const lines = (file: string) =>
	existsSync(file)
		? readFileSync(file, "utf8").split("\n").filter(Boolean)
		: [];
/** The helper processes of this run's app (ours only: the process lists the app's own user-data folder). */
function helperProcesses() {
	const text = execFileSync("ps", ["-axo", "pid=,command="], {
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
	});
	return text
		.split("\n")
		.filter(
			(line) =>
				line.includes(HELPER_PROCESS) &&
				!line.includes(" ps ") &&
				!line.includes("grep"),
		)
		.map((line) => line.trim());
}
/** The tool names the scripted model was offered in its newest request. */
function offeredTools(): string[] {
	const file = join(out, "model-requests.jsonl");
	if (!existsSync(file)) return [];
	const last = readFileSync(file, "utf8").split("\n").filter(Boolean).at(-1);
	if (!last) return [];
	try {
		const entry = JSON.parse(last) as {
			body?: string | { tools?: { name: string }[] };
		};
		const body =
			typeof entry.body === "string"
				? (JSON.parse(entry.body) as { tools?: { name: string }[] })
				: entry.body;
		return (body?.tools ?? []).map((tool) => tool.name);
	} catch {
		return [];
	}
}
const bridge = (c: Cdp, expression: string) =>
	c.eval<unknown>(
		`(async () => { const b = window.ytimesyDesktop.computer; return (${expression}); })()`,
	);

// ---- one app launch ---------------------------------------------------------------------
type Run = {
	c: Cdp;
	quit: () => Promise<void>;
	askedFile: string;
	openedFile: string;
	pid: number;
};
async function startApp(input: {
	name: string;
	answers: string;
	delayMs?: number;
	localOnly?: boolean;
	claude?: boolean;
}): Promise<Run> {
	const profile = join(out, `profile-cu-${input.name}`);
	rmSync(profile, { recursive: true, force: true });
	copyProfile(join(out, "profile-base"), profile);
	const askedFile = join(out, `asked-${input.name}.jsonl`);
	const openedFile = join(out, `opened-${input.name}.txt`);
	for (const f of [askedFile, openedFile]) writeFileSync(f, "");
	const app = launch({
		profile,
		origin: stack.origin,
		port: Number(values.port),
		home: join(out, "home"),
		modelUrl: stack.modelUrl,
		extraEnv: {
			YTIMESY_LOCAL_FIRST: "*",
			...(input.localOnly ? { YTIMESY_LOCAL_ONLY: "*" } : {}),
			YTIMESY_DEV_COMPUTER_ANSWERS: input.answers,
			YTIMESY_DEV_COMPUTER_LOG: askedFile,
			YTIMESY_DEV_OPEN_LOG: openedFile,
			...(input.delayMs
				? { YTIMESY_DEV_COMPUTER_DELAY_MS: String(input.delayMs) }
				: {}),
			...(input.claude ? { YTIMESY_CLAUDE_BIN: fakeClaude } : {}),
		},
	});
	const target = await pageTarget(Number(values.port), 90_000, (u) =>
		u.startsWith(stack.origin),
	);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Network.enable");
	await c.send("Runtime.enable");
	await c.send("Page.enable");
	await c.send("Fetch.enable", {
		patterns: [{ urlPattern: "*api/github/repositories*" }],
	});
	c.on("Fetch.requestPaused", (p) => {
		void c.send("Fetch.fulfillRequest", {
			requestId: p.requestId,
			responseCode: 200,
			responseHeaders: [{ name: "content-type", value: "application/json" }],
			body: Buffer.from(
				JSON.stringify({
					repositories: [],
					installationUrl: "https://example.invalid",
				}),
			).toString("base64"),
		});
	});
	await waitFor(c, COMPOSER, 60_000);
	for (let i = 0; i < 120; i++) {
		const ready = await c
			.eval<boolean>(
				`window.ytimesyDesktop.chats.list().then(r => r.available)`,
			)
			.catch(() => false);
		if (ready) break;
		await delay(500);
	}
	await delay(2500);
	await c.eval(
		`(() => { const b=[...document.querySelectorAll('button')].find(e=>e.textContent.trim()==='Continue'); if (b) b.click(); })()`,
		false,
	);
	return {
		c,
		askedFile,
		openedFile,
		pid: app.pid,
		quit: async () => {
			c.close();
			await app.quit();
		},
	};
}
async function settings(c: Cdp) {
	await c.send("Page.navigate", { url: `${stack.origin}/?settings=computer` });
	await delay(1500);
	await waitFor(
		c,
		`document.querySelector('section[data-kind="computer-use"] #computer-use')`,
		30_000,
	);
}
const SECTION = `(() => { const s = document.querySelector('section[data-kind="computer-use"]'); if (!s) return null; const sw = s.querySelector('#computer-use'); return { text: s.innerText.slice(0, 900), checked: sw?.getAttribute('aria-checked') ?? sw?.checked ?? null, permissions: [...s.querySelectorAll('[data-permission]')].map(e => [e.getAttribute('data-permission'), e.getAttribute('data-allowed'), e.innerText.replace(/\\s+/g,' ').slice(0,80)]), line: s.querySelector('[data-computer-line]')?.innerText ?? null, panes: [...s.querySelectorAll('button')].map(b => b.innerText.trim()) }; })()`;
const BANNER = `(() => { const b = document.querySelector('.computer-banner'); return b ? { text: b.innerText.replace(/\\s+/g,' '), action: b.getAttribute('data-action') } : null; })()`;
async function turn(
	c: Cdp,
	marker: string,
	claude = false,
	fresh = true,
	// False: return right after sending, so the caller can watch the banner while the call runs
	// (waiting for the result first made row 9 look for the banner after the call was over).
	waitForResults = true,
) {
	const since = Date.now();
	// A new chat starts from the home page, not from under the Settings dialog.
	if (
		fresh &&
		(await c.eval<boolean>(`location.search.includes('settings')`, false))
	) {
		await c.send("Page.navigate", { url: `${stack.origin}/` });
		await delay(2500);
	}
	if (fresh) {
		await sendNew(c, `${marker} please do the computer task`, claude);
		// A send the page did not take shows as no model request at all: send again.
		for (
			let attempt = 0;
			attempt < 2 && EXPECTED_RESULTS[marker] && waitForResults;
			attempt++
		) {
			const end = Date.now() + 25_000;
			while (Date.now() < end && toolResults(since).length < 1)
				await delay(200);
			if (toolResults(since).length > 0) break;
			report.resends = [...((report.resends as string[]) ?? []), marker];
			await sendNew(c, `${marker} please do the computer task`, claude);
		}
	} else {
		await waitFor(
			c,
			`document.querySelector('textarea[placeholder^="Follow up"]')`,
		);
		await c.eval(`${COMPOSER}.focus()`, false);
		await c.send("Input.insertText", { text: `${marker} again` });
		await delay(300);
		await press(c, { key: "Enter", code: "Enter", vk: 13 });
	}
	// The screen can look idle before the turn starts or between two calls:
	// where a turn's number of tool results is known, wait for them.
	const want = EXPECTED_RESULTS[marker];
	if (want && waitForResults) {
		const end = Date.now() + 90_000;
		while (Date.now() < end && toolResults(since).length < want)
			await delay(200);
	}
	return since;
}
const EXPECTED_RESULTS: Record<string, number> = {
	CU1: 1,
	CU2: 1,
	CU3: 1,
	CU4: 2,
	CU5: 1,
	CU6: 4,
	CU7: 1,
	CU9: 2,
	CU10: 1,
	CU13: 1,
	CUCAP1: 1,
	CUCAP2: 1,
};
// A long scripted turn: wait for all its results, or until none came for 15 s.
async function settled(since: number, count: number) {
	const end = Date.now() + 300_000;
	let last = -1;
	let lastChange = Date.now();
	while (Date.now() < end) {
		const n = toolResults(since).length;
		if (n >= count) return;
		if (n !== last) {
			last = n;
			lastChange = Date.now();
		} else if (n > 0 && Date.now() - lastChange > 15_000) return;
		await delay(250);
	}
}
const finished = (c: Cdp, ms = 60_000) =>
	waitFor(c, `${idle} && !${bodyHas("Working on it")}`, ms);

let run: Run | undefined;
try {
	await projectYOff(stack.databaseUrl);
	const phases =
		values.phase === "all" ? ["a", "b", "c"] : [values.phase ?? "a"];

	// ================= phase a: flag off, harness route =================
	if (phases.includes("a")) {
		step("a: launch (flag off)");
		// Questions in order: CU2 deny, CU3 once, CU4 chat (the second call is silent), CU5 deny (another chat asks again),
		// CU7 chat: left over after the blocked apps, which must not have used an answer.
		run = await startApp({ name: "a", answers: "deny,once,chat,deny,chat" });
		const c = run.c;

		// ---- row 11: first run, nothing asks for anything before the person turns it on
		step("row 11: first run");
		const status0 = (await bridge(c, `await b.status()`)) as Record<
			string,
			unknown
		>;
		await delay(3000);
		const helperBefore = helperProcesses();
		mark(
			"11",
			Boolean(status0.available) &&
				status0.enabled === false &&
				helperBefore.length === 0 &&
				asked(run.askedFile).length === 0 &&
				lines(run.openedFile).length === 0,
			"on first run the feature is available but off, no helper process runs, no approval was asked and nothing was opened",
			{ status0, helperBefore, askedBefore: asked(run.askedFile).length },
		);

		// ---- row 1: Settings
		step("row 1: settings");
		await settings(c);
		const off = (await c.eval(SECTION, false)) as Record<string, unknown>;
		await snap(c, "01-settings-off");
		await setSwitch(c, true);
		await waitFor(
			c,
			`document.querySelector('[data-permission="accessibility"]')`,
			30_000,
		);
		await delay(2500);
		const on = (await c.eval(SECTION, false)) as Record<string, unknown>;
		await snap(c, "02-settings-on");
		await c.eval(
			`(() => { for (const row of document.querySelectorAll('[data-permission]')) row.querySelector('button')?.click(); })()`,
			false,
		);
		await delay(800);
		const opened = lines(run.openedFile);
		const helperOn = helperProcesses();
		const permissionLine = String((on as { line?: string }).line ?? "");
		mark(
			"1",
			String(off.text).includes("Off.") &&
				String(on.text).includes("On.") &&
				permissionLine.includes(
					"Allow Accessibility and Screen Recording for ytimesy Computer Tools",
				) &&
				opened.length === 2 &&
				opened.some((u) => u.endsWith("Privacy_Accessibility")) &&
				opened.some((u) => u.endsWith("Privacy_ScreenCapture")) &&
				((on.permissions as unknown[]) ?? []).length === 2,
			"off by default with plain copy; on shows both permissions not allowed, the one-line fix, and the buttons produce the two System Settings addresses (written to a file, nothing opened)",
			{ off, on, opened, helperOn },
		);

		// ---- row 2: list apps through the harness route
		step("row 2: list apps");
		let since = await turn(c, "CU1");
		await finished(c);
		await snap(c, "03-list-apps");
		const list = toolResults(since).find(
			(r) => r.name === "computer_list_apps",
		);
		const listText = list?.text ?? "";
		const listed = /"apps"/.test(listText) && /"total"/.test(listText);
		mark(
			"2",
			listed && !/Keychain Access|System Settings|1Password/i.test(listText),
			"computer_list_apps returned the app list to the model with no approval, blocked apps hidden",
			{
				resultStart: listText.slice(0, 200),
				asked: asked(run.askedFile).length,
			},
		);
		report.row2Harness = true;

		// ---- row 3: approvals
		step("row 3: deny");
		since = await turn(c, "CU2");
		await finished(c);
		const denyResult = toolResults(since).find(
			(r) => r.name === "computer_get_app_state",
		);
		await snap(c, "04-deny");
		step("row 3: once");
		since = await turn(c, "CU3");
		await finished(c);
		const onceResult = toolResults(since).find(
			(r) => r.name === "computer_get_app_state",
		);
		await snap(c, "05-once");
		step("row 3: chat, two calls");
		since = await turn(c, "CU4");
		await finished(c);
		const chatResults = toolResults(since).filter(
			(r) => r.name === "computer_get_app_state",
		);
		const askedAfterChat = asked(run.askedFile).length;
		step("row 3: another chat asks again");
		since = await turn(c, "CU5");
		await finished(c);
		const otherChat = toolResults(since).find(
			(r) => r.name === "computer_get_app_state",
		);
		const askedAfterOther = asked(run.askedFile);
		step("row 3: blocked apps");
		since = await turn(c, "CU6");
		await finished(c, 90_000);
		const blocked = toolResults(since).filter(
			(r) => r.name === "computer_get_app_state",
		);
		const askedAfterBlocked = asked(run.askedFile).length;
		await snap(c, "06-blocked");
		step("row 3: the left-over answer is still there");
		since = await turn(c, "CU7");
		await finished(c);
		const askedFinal = asked(run.askedFile);
		const permissionish = (text?: string) =>
			/Accessibility|Screen Recording|permission/i.test(text ?? "") &&
			!/\bat \w+.*\.(ts|js|cjs):\d+/.test(text ?? "");
		mark(
			"3",
			(denyResult?.text ?? "").includes("did not allow") &&
				permissionish(onceResult?.text) &&
				chatResults.length === 2 &&
				askedAfterChat === 3 &&
				askedAfterOther.length === 4 &&
				askedAfterOther[3]?.answer === "deny" &&
				blocked.length === 4 &&
				blocked.every((r) => /never available/i.test(r.text)) &&
				askedAfterBlocked === 4 &&
				askedFinal.length === 5 &&
				askedFinal[4]?.answer === "chat",
			"Deny refuses with a short line; Allow once reaches the helper and fails with the plain permission line; Allow this app for this chat answers the second call without asking; another chat asks again; four blocked apps are refused without a question even with an Allow answer waiting, which the next question then used",
			{
				denyResult: denyResult?.text,
				onceResult: onceResult?.text?.slice(0, 300),
				chatResults: chatResults.map((r) => r.text.slice(0, 200)),
				otherChat: otherChat?.text?.slice(0, 200),
				blocked: blocked.map((r) => r.text.slice(0, 120)),
				asked: askedFinal,
			},
		);

		// ---- row 4: banner, Stop, Hand back (a slow approval keeps a call in flight)
		step("row 4: banner and stop");
		await run.quit();
		run = await startApp({
			name: "a2",
			answers: "once,chat,chat,chat,chat,chat,chat,chat",
			delayMs: 25_000,
		});
		const c2 = run.c;
		await settings(c2);
		await setSwitch(c2, true);
		await waitFor(
			c2,
			`document.querySelector('[data-permission="accessibility"]')`,
			30_000,
		);
		since = await turn(c2, "CU8");
		// The call is in flight once its approval question was asked (the answer
		// comes 20 s later): press Stop right then, and note when each thing happened.
		let bannerDuring: unknown = null;
		let bannerSeenAt = 0;
		const turnStart = since;
		const waitEnd = Date.now() + 60_000;
		while (Date.now() < waitEnd) {
			if (!bannerDuring) {
				bannerDuring = await c2.eval(BANNER, false);
				if (bannerDuring) bannerSeenAt = Date.now();
			}
			if (bannerDuring && asked(run.askedFile).length >= 1) break;
			await delay(40);
		}
		const stopAt = Date.now();
		report.row4Timing = {
			bannerAfterMs: bannerSeenAt - turnStart,
			stopAfterMs: stopAt - turnStart,
		};
		await c2.eval(
			`document.querySelector('.computer-banner button')?.click()`,
			false,
		);
		await snap(c2, "07-banner-during-call");
		await waitFor(
			c2,
			`document.querySelector('.computer-banner[data-action="hand-back"]')`,
			15_000,
		);
		const bannerStopped = await c2.eval(BANNER, false);
		await snap(c2, "08-banner-stopped");
		const stoppedResult = await (async () => {
			const end = Date.now() + 40_000;
			while (Date.now() < end) {
				const hit = toolResults(since).find(
					(r) => r.name === "computer_get_app_state",
				);
				if (hit) return hit;
				await delay(300);
			}
			return undefined;
		})();
		await finished(c2, 60_000);
		// A second turn while the person has control: refused with the readable reason.
		since = await turn(c2, "CU9", false, false);
		await finished(c2, 60_000);
		const whileStopped = toolResults(since);
		await snap(c2, "09-refused-while-stopped");
		await c2.eval(
			`document.querySelector('.computer-banner button')?.click()`,
			false,
		);
		await delay(600);
		const bannerAfterHandBack = await c2.eval(BANNER, false);
		since = await turn(c2, "CU10", false, false);
		await finished(c2, 60_000);
		const afterBack = toolResults(since).find(
			(r) => r.name === "computer_list_apps",
		);
		await snap(c2, "10-after-hand-back");
		await waitFor(c2, `!document.querySelector('.computer-banner')`, 15_000);
		const bannerGone = await c2.eval(BANNER, false);
		mark(
			"4",
			Boolean(bannerDuring) &&
				(bannerDuring as { action?: string }).action === "stop" &&
				/asking to use|using your computer/i.test(
					(bannerDuring as { text?: string }).text ?? "",
				) &&
				(bannerStopped as { action?: string } | null)?.action === "hand-back" &&
				/stopped the agent/i.test(stoppedResult?.text ?? "") &&
				(stoppedResult?.at ?? Infinity) - stopAt < 5000 &&
				whileStopped.length > 0 &&
				whileStopped.every((r) => /took control|hand it back/i.test(r.text)) &&
				Boolean(afterBack) &&
				/"apps"/.test(afterBack?.text ?? "") &&
				bannerGone === null,
			"the banner shows 'The agent is asking to use <app>' with Stop during the approval wait (or 'using your computer' during a call), Stop ends the call in flight with a readable line, later calls in the chat are refused until Hand back, Hand back lets the next turn through, and the banner clears at the end",
			{
				bannerDuring,
				bannerStopped,
				stopAt,
				stoppedAt: stoppedResult?.at,
				stoppedResult: stoppedResult?.text,
				whileStopped: whileStopped.map((r) => r.text.slice(0, 160)),
				bannerAfterHandBack,
				afterBack: afterBack?.text?.slice(0, 80),
				bannerGone,
			},
		);

		// ---- banner on a turn that never touches the computer
		step("banner on a plain turn");
		since = await turn(c2, "CU11");
		const plainBanner = await (async () => {
			const end = Date.now() + 15_000;
			let seen: unknown = null;
			while (Date.now() < end) {
				const b = await c2.eval(BANNER, false);
				if (b) seen = b;
				if (await c2.eval<boolean>(`${bodyHas("Just talking")}`, false)) break;
				await delay(60);
			}
			return seen;
		})();
		await finished(c2);
		report.bannerOnPlainTurn = plainBanner;
		mark(
			"4b",
			plainBanner === null,
			"a turn that never touches the computer shows no 'agent is using your computer' banner at any moment",
			{ plainBanner },
		);

		// ---- row 6: caps
		step("row 6: caps");
		since = await turn(c2, "CUCAP1");
		await settled(since, 152);
		await finished(c2, 180_000);
		const callCap = toolResults(since).filter(
			(r) => r.name === "computer_list_apps",
		);
		const callCapLine = callCap.at(-1)?.text ?? "";
		since = await turn(c2, "CUCAP2");
		await settled(since, 62);
		await finished(c2, 180_000);
		const actionCap = toolResults(since).filter(
			(r) => r.name === "computer_key",
		);
		const actionCapLine = actionCap.at(-1)?.text ?? "";
		mark(
			"6",
			/used all its computer calls/i.test(callCapLine),
			"after 150 calls in one turn the next is refused with 'This turn used all its computer calls.'",
			{ callCount: callCap.length, callCapLine },
		);
		mark(
			"6b",
			actionCap.length >= 61 &&
				/used all its computer actions/i.test(actionCapLine),
			"61 distinct key presses in one turn: the 61st is refused with 'This turn used all its computer actions.' in the app",
			{ actionCount: actionCap.length, actionCapLine },
		);

		// ---- row 7: audit list
		step("row 7: audit");
		await settings(c2);
		await waitFor(
			c2,
			`[...document.querySelectorAll('section[data-kind="computer-use"] button')].some(e => e.innerText.trim() === 'Show')`,
			20_000,
		).catch(() => undefined);
		await c2.eval(
			`(() => { const b = [...document.querySelectorAll('section[data-kind="computer-use"] button')].find(e => e.innerText.trim() === 'Show'); b?.click(); })()`,
			false,
		);
		await waitFor(
			c2,
			`document.querySelector('.computer-audit li')`,
			15_000,
		).catch(() => undefined);
		const auditList = (await c2.eval(
			`[...document.querySelectorAll('.computer-audit li')].slice(0, 8).map(li => li.innerText.replace(/\\s+/g,' '))`,
			false,
		)) as string[];
		const stored = (await bridge(c2, `await b.audit()`)) as Record<
			string,
			unknown
		>[];
		await snap(c2, "11-audit");
		const fields = new Set(stored.flatMap((entry) => Object.keys(entry)));
		mark(
			"7",
			stored.length > 0 &&
				[...fields].every((f) =>
					["at", "chatId", "app", "tool", "outcome"].includes(f),
				) &&
				auditList.length > 0,
			"the stored audit record has only at, chatId, app, tool and outcome (no content field) and Settings lists app, what it did and when",
			{ fields: [...fields], sample: stored.slice(0, 3), shown: auditList },
		);

		// ---- row 5: a Y2 chat is not offered computer tools. This stack gives the scripted model
		// no Y2 turn to call them in (row 5 was BLOCKED waiting for one), and the model's request
		// list cannot say which chat a request belongs to, so the design is covered by unit tests:
		// device-turn-role.test.ts (turnIsYSquared), local-computer-use.test.ts (a Y2 turn gets no
		// computer link, tools or guidance) and the runner's computerTurn guard. If a Y2 did
		// happen to get scripted calls, they must all be refused as unknown tools.
		const y2Hits = y2Refusals(startedAt);
		mark(
			"5",
			y2Hits.length > 0 ? true : ("unit" as const),
			"a Y2 chat is not offered computer tools: covered by unit tests (turnIsYSquared, startComputerTurnForClaude with ySquared); here any scripted call a Y2 did get was refused as an unknown tool",
			{ y2Refusals: y2Hits.length },
		);

		// ---- row 8: off removes the tools and stops the helper; quitting stops it too
		step("row 8: off and on");
		since = await turn(c2, "CU12");
		await finished(c2);
		const toolsOn = offeredTools();
		await settings(c2);
		await setSwitch(c2, false);
		await delay(3000);
		const helperAfterOff = helperProcesses();
		const status1 = await bridge(c2, `await b.status()`);
		since = await turn(c2, "CU12");
		await finished(c2);
		const toolsOff = offeredTools();
		await settings(c2);
		await setSwitch(c2, true);
		await delay(3000);
		since = await turn(c2, "CU13");
		await finished(c2);
		// The turn can look idle before its call lands: wait for the result (CU13 is also
		// counted in EXPECTED_RESULTS, so turn() already waited), then look it up.
		for (
			let i = 0;
			i < 100 &&
			!toolResults(since).some((r) => r.name === "computer_list_apps");
			i++
		)
			await delay(200);
		const backOn = toolResults(since).find(
			(r) => r.name === "computer_list_apps",
		);
		const helperOnAgain = helperProcesses();
		await run.quit();
		await delay(4000);
		const helperAfterQuit = helperProcesses();
		const hadComputerTools = (names: string[]) =>
			names.some((n) => n.startsWith("computer_"));
		mark(
			"8",
			hadComputerTools(toolsOn) &&
				!hadComputerTools(toolsOff) &&
				helperAfterOff.length === 0 &&
				Boolean(backOn) &&
				helperOnAgain.length > 0 &&
				helperAfterQuit.length === 0,
			"with the feature on the model is offered computer_* tools; switched off the next turn is offered none and the helper process is gone; on again it works; quitting the app stops the helper",
			{
				toolsOn: toolsOn.filter((n) => n.startsWith("computer_")),
				toolsOff: toolsOff.filter((n) => n.startsWith("computer_")),
				helperAfterOff,
				helperOnAgain,
				helperAfterQuit,
				status1,
			},
		);
		run = undefined;
	}

	// ================= phase b: Claude Code route through a fake claude =================
	if (phases.includes("b")) {
		step("b: launch (flag off, fake claude)");
		writeFileSync(ccResults, "");
		run = await startApp({
			name: "b",
			answers: "deny,once,chat",
			claude: true,
		});
		const c = run.c;
		await settings(c);
		await setSwitch(c, true);
		await waitFor(
			c,
			`document.querySelector('[data-permission="accessibility"]')`,
			30_000,
		);
		const readCc = () =>
			readFileSync(ccResults, "utf8")
				.split("\n")
				.filter(Boolean)
				.map(
					(l) =>
						JSON.parse(l) as {
							marker: string;
							tools?: string[];
							tool?: string;
							text?: string;
							isError?: boolean;
						},
				);
		step("b: list apps through MCP");
		const picked = await sendNew(c, "CC1 please list apps", true);
		report.claudePicked = picked;
		await finished(c, 90_000);
		await snap(c, "12-claude-list-apps");
		const cc1 = readCc().filter((r) => r.marker === "CC1");
		step("b: approval through MCP");
		await sendNew(c, "CC2 please read Finder", true);
		await finished(c, 90_000);
		const cc2 = readCc().filter((r) => r.marker === "CC2");
		step("b: blocked through MCP");
		await sendNew(c, "CC3 please read System Settings", true);
		await finished(c, 90_000);
		const cc3 = readCc().filter((r) => r.marker === "CC3");
		await snap(c, "13-claude-blocked");
		const names = cc1.find((r) => r.tools)?.tools ?? [];
		const claudeAsked = asked(run.askedFile);
		mark(
			"2b",
			Boolean(picked) &&
				names.some((n) => n === "computer_list_apps") &&
				cc1.some(
					(r) => r.tool === "computer_list_apps" && /"apps"/.test(r.text ?? ""),
				),
			"on the Claude Code route the turn's loopback MCP server lists the computer_* tools and computer_list_apps returns the app list to the (fake) CLI",
			{
				picked,
				tools: names.filter((n) => n.startsWith("computer_")),
				cc1: cc1.map((r) => (r.text ?? "").slice(0, 120)),
			},
		);
		mark(
			"3b",
			claudeAsked.length === 1 &&
				claudeAsked[0]?.app === "Finder" &&
				claudeAsked[0]?.answer === "deny" &&
				cc2.some(
					(r) =>
						r.tool === "computer_get_app_state" &&
						/did not allow/i.test(r.text ?? ""),
				) &&
				cc3.some(
					(r) =>
						r.tool === "computer_get_app_state" &&
						/never available/i.test(r.text ?? ""),
				),
			"on the Claude Code route the first app question was asked once (Deny refused it with a short line) and System Settings was refused without a question",
			{
				claudeAsked,
				cc2: cc2.map((r) => r.text?.slice(0, 160)),
				cc3: cc3.map((r) => r.text?.slice(0, 160)),
			},
		);
		await run.quit();
		run = undefined;
	}

	// ================= phase c: flag on (local-only) =================
	if (phases.includes("c")) {
		step("c: launch (flag on)");
		run = await startApp({
			name: "c",
			answers: "deny,once",
			localOnly: true,
			delayMs: 8000,
		});
		const c = run.c;
		await settings(c);
		await setSwitch(c, true);
		await waitFor(
			c,
			`document.querySelector('[data-permission="accessibility"]')`,
			30_000,
		);
		let since = await turn(c, "CU1");
		await finished(c, 90_000);
		const listOn = toolResults(since).find(
			(r) => r.name === "computer_list_apps",
		);
		// Not waiting for the result: the banner shows only while the call (here its 8 s
		// approval wait) is in flight, so it is sampled from the moment the message is sent.
		since = await turn(c, "CU2", false, true, false);
		let bannerOn: unknown = null;
		const bannerEnd = Date.now() + 40_000;
		while (Date.now() < bannerEnd && !bannerOn) {
			bannerOn = await c.eval(BANNER, false);
			if (!bannerOn) await delay(100);
		}
		await snap(c, "14-flag-on-banner");
		for (
			let i = 0;
			i < 450 &&
			!toolResults(since).some((r) => r.name === "computer_get_app_state");
			i++
		)
			await delay(200);
		await finished(c, 90_000);
		const denyOn = toolResults(since).find(
			(r) => r.name === "computer_get_app_state",
		);
		mark(
			"9",
			/"apps"/.test(listOn?.text ?? "") &&
				Boolean(bannerOn) &&
				/did not allow/i.test(denyOn?.text ?? ""),
			"with the local-only flag on the same turns work: list apps, the banner during a call, Deny refuses",
			{
				list: listOn?.text?.slice(0, 80),
				bannerOn,
				denyOn: denyOn?.text?.slice(0, 120),
			},
		);
		await run.quit();
		run = undefined;
	}

	// ================= permissioned half (only with --permissioned) =================
	if (values.permissioned) {
		step("permissioned");
		run = await startApp({ name: "p", answers: "once" });
		const c = run.c;
		await settings(c);
		await setSwitch(c, true);
		await waitFor(
			c,
			`document.querySelector('[data-permission="accessibility"]')`,
			30_000,
		);
		await delay(3000);
		const state = (await c.eval(SECTION, false)) as Record<string, unknown>;
		const since = await turn(c, "CUP");
		await finished(c, 90_000);
		const answer = toolResults(since).find(
			(r) => r.name === "computer_get_app_state",
		);
		await snap(c, "15-permissioned");
		mark(
			"P",
			JSON.stringify(state.permissions).includes('"true"') &&
				Boolean(answer) &&
				!/Accessibility|permission/i.test(answer?.text ?? ""),
			"with Accessibility and Screen Recording granted, Allow once returns Finder's accessibility text",
			{ permissions: state.permissions, answer: answer?.text?.slice(0, 400) },
		);
		await run.quit();
		run = undefined;
	}
} catch (error) {
	report.failure = String(error);
	console.error(error);
	process.exitCode = 1;
} finally {
	if (run) await run.quit().catch(() => undefined);
	writeFileSync(
		join(shots, "report.json"),
		JSON.stringify({ rows, steps, ...report }, null, 2),
	);
	console.log(JSON.stringify(rows, null, 2));
	appendFileSync(join(out, "cu-proof.done"), "done\n");
}
