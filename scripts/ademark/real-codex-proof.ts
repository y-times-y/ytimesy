// Real Codex (the ChatGPT plan) on this computer, in the real desktop app (hidden window, throwaway
// profile, ports and database; the Codex CLI's login is a COPY in the run's own HOME, as
// e2e-real-app.ts does). Tiny prompts, three real turns:
//   1. standard speed: "Reply with exactly: ok"
//   2. Fast speed chosen in the model picker's Speed row: "Reply with exactly: ok2"
//   3. a long turn (a shell sleep) stopped from the page's own Stop button
// The tier each request carried is read back from <out>/tier.jsonl. No such log is in the product:
// for a run, temporarily patch deviceCodexAccess's `send` (src/server/jobs/device-codex.ts) to
// append { model, service_tier } of each request body to $YTIMESY_DEBUG_CODEX_TIER (and, to spend no
// tokens, to throw after reading it), then revert the patch. Fast is proven by "priority" there.
//
//   node --import tsx scripts/ademark/real-codex-proof.ts --out <dir> [--port 19450] [--model "GPT-6.2 Sol"]
//
// Needs stack.ts and e2e-real-app.ts running in the same --out. Page screenshots only (CDP).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
		port: { type: "string", default: "19450" },
		model: { type: "string", default: "GPT-6.2 Sol" },
		// One real turn only: Fast chosen before the first message (no standard turn, no Stop turn).
		"fast-only": { type: "boolean", default: false },
		// One standard real turn ("Reply with exactly: ok") and nothing else.
		"ok-only": { type: "boolean", default: false },
		// Delegation (docs/local-helpers.md): a reader helper awaited, then a writer helper whose report arrives as a message.
		delegate: { type: "boolean", default: false },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const shots = join(out, "shots-codex");
mkdirSync(shots, { recursive: true });
const tierFile = join(out, "tier.jsonl");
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
}, 600_000).unref?.();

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
async function sendText(c: Cdp, message: string) {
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
const tierLines = () =>
	existsSync(tierFile)
		? readFileSync(tierFile, "utf8")
				.split("\n")
				.filter(Boolean)
				.map((line) => JSON.parse(line) as Record<string, unknown>)
		: [];
const answered = (c: Cdp, text: string, ms: number) =>
	waitFor(
		c,
		`[...document.querySelectorAll('[data-role=assistant]')].some(e => new RegExp('^\\\\s*${text}[.!]?\\\\s*$', 'i').test(e.innerText.trim()))`,
		ms,
	);
async function openPicker(c: Cdp) {
	await c.eval(
		`document.querySelector('#session-harness-select').click()`,
		false,
	);
	await waitFor(c, `document.querySelector('[data-model-option]')`, 15_000);
}

try {
	// ---- a new chat on this computer, the Codex plan's model --------------------------
	await waitFor(c, COMPOSER, 60_000);
	// What the page hands the bridge on a send (the request object's own fields, never the text).
	results.traceInstalled = await c.eval<boolean>(
		`(() => { try { const chats = window.ytimesyDesktop.chats; const orig = chats.send; window.__sends = []; chats.send = function (r) { window.__sends.push({ keys: Object.keys(r || {}), speed: r && r.speed, variant: r && r.variant, modelId: r && r.modelId }); return orig.apply(this, arguments); }; return chats.send !== orig; } catch (e) { return String(e); } })()`,
		false,
	);
	await delay(2500);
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
	await openPicker(c);
	results.models = await c.eval<string[]>(
		`[...document.querySelectorAll('[data-local-source] [data-model-option]')].map(e => e.textContent.trim().slice(0, 40))`,
		false,
	);
	await clickText(
		c,
		"[data-local-source] [data-model-option]",
		String(values.model),
	);
	await delay(600);
	// The card of the chosen model: does it carry a Speed row?
	results.speedRowStandard = await c.eval<boolean>(
		`Boolean(document.querySelector('[aria-label="Speed"]'))`,
		false,
	);
	results.pickerText = (
		await c.eval<string>(
			`(document.querySelector('.model-picker-settings')?.innerText || '').slice(0, 200)`,
			false,
		)
	).replace(/\n/g, " | ");
	await shot("0-picker");
	if (values["fast-only"]) {
		// Choosing a model closes the picker; its card (with the Speed row) shows when it is opened again.
		if (
			await c.eval<boolean>(
				`Boolean(document.querySelector('[data-model-option]'))`,
				false,
			)
		)
			await press(c, { key: "Escape", code: "Escape", vk: 27 });
		await delay(500);
		await openPicker(c);
		await delay(500);
		results.speedRowFound = await waitFor(
			c,
			`document.querySelector('[aria-label="Speed"]')`,
			8000,
		);
		if (results.speedRowFound) {
			await c.eval(
				`document.querySelector('[aria-label="Speed"]').click()`,
				false,
			);
			await waitFor(
				c,
				`[...document.querySelectorAll('[role=option]')].some(e => /fast/i.test(e.textContent))`,
				8000,
			);
			results.speedOptions = await c.eval<string[]>(
				`[...document.querySelectorAll('[role=option]')].map(e => e.textContent.trim().slice(0, 40))`,
				false,
			);
			await clickText(c, "[role=option]", "Fast");
			await delay(500);
		}
		await shot("0b-fast-chosen");
	}
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	await waitFor(
		c,
		`document.querySelector('[data-kind=local-folder]')`,
		10_000,
	);

	if (values.delegate) {
		const toolNames = () =>
			c.eval<string[]>(
				`(document.body.innerText.match(/(Count files|Make file|researcher|writer|helper)[^\\n]{0,70}/gi) || []).slice(0, 12)`,
				false,
			);
		await sendText(
			c,
			"Use the agent tool to start a read-only researcher helper titled 'Count files' with this brief: 'List the entries in the repository root folder (names only) and reply with only how many there are.' Set wait to true. When its report comes back, reply with exactly: HELPER-COUNT:<the number>",
		);
		await waitFor(c, `location.pathname.includes('/thread/')`, 20_000);
		results.chatUrl = await c.eval<string>("location.pathname", false);
		results.readerAnswered = await waitFor(
			c,
			`[...document.querySelectorAll('[data-role=assistant]')].some(e => /HELPER-COUNT:\\s*\\d+/.test(e.innerText))`,
			300_000,
		);
		results.readerReply = (
			await c.eval<string>(
				`(() => { const a=[...document.querySelectorAll('[data-role=assistant]')]; return a.length ? a[a.length-1].innerText : ''; })()`,
				false,
			)
		).slice(0, 120);
		results.readerTools = await toolNames();
		await shot("d1-reader");
		await sendText(
			c,
			"Now use the agent tool to start a writer helper titled 'Make file' with this brief: 'Create a file named helper-made.txt in your checkout containing the single line hello-from-helper, then report the file name.' Do not wait. When its report arrives as a message, reply with exactly: WRITER-DONE",
		);
		results.writerDone = await waitFor(
			c,
			`[...document.querySelectorAll('[data-role=assistant]')].some(e => /WRITER-DONE/.test(e.innerText))`,
			420_000,
		);
		results.writerTools = await toolNames();
		await shot("d2-writer");
		finish(0);
	}

	// ---- 1. standard speed --------------------------------------------------------------
	const before1 = tierLines().length;
	const firstText = values["fast-only"] ? "ok2" : "ok";
	await sendText(c, `Reply with exactly: ${firstText}`);
	await waitFor(c, `location.pathname.includes('/thread/')`, 20_000);
	results.ok1 = await answered(c, firstText, 120_000);
	results.chatUrl = await c.eval<string>("location.pathname", false);
	await delay(1500);
	results.tier1 = tierLines().slice(before1);
	await shot("1-standard");
	if (values["ok-only"]) finish(0);
	if (values["fast-only"]) {
		results.boltShown = await c.eval<boolean>(
			`Boolean(document.querySelector('.harness-select-speed'))`,
			false,
		);
		results.bridgeSends = await c.eval<unknown>(`window.__sends`, false);
		results.tierAll = tierLines();
		finish(0);
	}

	// ---- 2. Fast ---------------------------------------------------------------------------
	await openPicker(c);
	results.speedRowFound = await waitFor(
		c,
		`document.querySelector('[aria-label="Speed"]')`,
		8000,
	);
	if (results.speedRowFound) {
		await c.eval(
			`document.querySelector('[aria-label="Speed"]').click()`,
			false,
		);
		await waitFor(
			c,
			`[...document.querySelectorAll('[role=option]')].some(e => /fast/i.test(e.textContent))`,
			8000,
		);
		results.speedOptions = await c.eval<string[]>(
			`[...document.querySelectorAll('[role=option]')].map(e => e.textContent.trim().slice(0, 40))`,
			false,
		);
		await clickText(c, "[role=option]", "Fast");
		await delay(500);
	}
	await shot("2a-fast-chosen");
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	results.boltShown = await c.eval<boolean>(
		`Boolean(document.querySelector('.harness-select-speed'))`,
		false,
	);
	const before2 = tierLines().length;
	await sendText(c, "Reply with exactly: ok2");
	results.ok2 = await answered(c, "ok2", 120_000);
	await delay(1500);
	results.tier2 = tierLines().slice(before2);
	results.pageErrorLine = (
		await c.eval<string>(
			`(() => { const t = document.body.innerText; const m = t.match(/Fast mode is not available[^\\n]*/); return m ? m[0] : ''; })()`,
			false,
		)
	).slice(0, 160);
	await shot("2b-fast-answer");

	// ---- 3. Stop on a real Codex turn ------------------------------------------------------
	await sendText(
		c,
		"Run the shell command `sleep 60` and then reply with exactly: done",
	);
	results.stopRunning = await waitFor(
		c,
		`document.querySelector('button[aria-label="Stop"]')`,
		60_000,
	);
	await delay(6000);
	await shot("3a-before-stop");
	results.stopClicked = await c.eval<boolean>(
		`(() => { const b = document.querySelector('button[aria-label="Stop"]'); if (!b) return false; b.click(); return true; })()`,
		false,
	);
	results.stopEnded = await waitFor(
		c,
		`!document.querySelector('button[aria-label="Stop"]')`,
		30_000,
	);
	await delay(3000);
	results.afterStopTail = (
		await c.eval<string>(`document.body.innerText.slice(-240)`, false)
	).replace(/\n/g, " | ");
	await shot("3b-after-stop");
	results.tierAll = tierLines();
	finish(0);
} catch (error) {
	results.failure = String(error).slice(0, 400);
	await shot("failure");
	results.tierAll = tierLines();
	finish(1);
}
