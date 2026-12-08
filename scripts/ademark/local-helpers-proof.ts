// Delegation for a chat whose content stays on this computer (docs/local-helpers.md): real turns, the
// real desktop app, tiny prompts. Attaches to the app e2e-real-app.ts started (same --out, own port)
// and drives a new chat on "This computer" on the model named by --model. A helper is a chat of the
// app's own store: the evidence is read from the page's own bridge (`chats.list()` names the helpers
// apart from the chats), never from the server (it holds nothing of a helper).
//
//   node --import tsx scripts/ademark/local-helpers-proof.ts --out <dir> --port 19450 \
//     --model "GPT-6.2 Sol" --tool agent --steps reader,writer
//
// Steps (each a real lead turn plus the helper turns it starts):
//   reader     a read-only helper counts the repository root; the lead's answer carries HELPER-COUNT:n
//   writer     a writer helper makes helper-made.txt (in its own worktree) and the lead says WRITER-DONE
//   parallel   two readers started in the same message; the lead answers BOTH:ALPHA-OK,BETA-OK
//   send       a helper sleeps; the lead agent_sends it a message while it runs; the message is in the helper's chat
//   stop       a helper sleeps 117 s; Stop on the lead; the sleep is gone and the helper is at rest
//   limit      a helper is asked to start a writer; the cloud's refusal reaches the helper
// `list` is printed after every step: helpers apart, chats never include a helper.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
		// The delegation tool as the model names it: `agent` (harness route) or `mcp__ytimesy__agent` (Claude Code).
		tool: { type: "string", default: "agent" },
		steps: { type: "string", default: "reader" },
		tag: { type: "string", default: "lh" },
		// Continue the chat already open instead of starting a new one (after a relaunch).
		continue: { type: "boolean", default: false },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const shots = join(out, `shots-${values.tag}`);
mkdirSync(shots, { recursive: true });
const steps = new Set(String(values.steps).split(","));
const tool = String(values.tool);
const results: Record<string, unknown> = { model: values.model, tool };
const c = await attachTo(Number(values.port));

const finish = (code: number) => {
	console.log(JSON.stringify(results, null, 1));
	writeFileSync(join(shots, "report.json"), JSON.stringify(results, null, 2));
	process.exit(code);
};
setTimeout(() => {
	results.timedOut = true;
	finish(2);
}, 590_000).unref?.();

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
async function openPicker(c: Cdp) {
	await c.eval(
		`document.querySelector('#session-harness-select').click()`,
		false,
	);
	await waitFor(c, `document.querySelector('[data-model-option]')`, 15_000);
}
const lastAssistant = (c: Cdp) =>
	c.eval<string>(
		`(() => { const a=[...document.querySelectorAll('[data-role=assistant]')]; return a.length ? a[a.length-1].innerText : ''; })()`,
		false,
	);
const assistantSays = (c: Cdp, pattern: string, ms: number) =>
	waitFor(
		c,
		`[...document.querySelectorAll('[data-role=assistant]')].some(e => ${pattern}.test(e.innerText))`,
		ms,
	);
/** The page's own bridge: the chats the sidebar lists and the helpers listed apart. */
const listed = () =>
	c.eval<{
		chats: { id: string; role?: string }[];
		helpers: {
			id: string;
			parentId: string;
			role: string;
			title: string;
			taskState: string;
			interrupted: boolean;
		}[];
	}>(
		`window.ytimesyDesktop.chats.list().then(l => ({ chats: (l.chats || []).map(e => ({ id: e.id, role: e.role })), helpers: (l.helpers || []).map(h => ({ id: h.id, parentId: h.parentId, role: h.role, title: h.title, taskState: h.taskState, interrupted: h.interrupted })) }))`,
	);
/** Every item text of one chat the store holds (a helper's transcript). */
const textOf = (chatId: string) =>
	c.eval<string>(
		`window.ytimesyDesktop.chats.page({ chatId: ${JSON.stringify(chatId)} }).then(p => JSON.stringify((p.items || []).map(i => i.text || i.message || i.command || '')).slice(0, 3000))`,
	);
const sleepers = (needle: string) => {
	try {
		return execFileSync("pgrep", ["-f", needle], { encoding: "utf8" })
			.split("\n")
			.filter(Boolean);
	} catch {
		return [];
	}
};
const record = async (name: string) => {
	const l = await listed();
	results[`${name}Helpers`] = l.helpers.map(
		(h) => `${h.role}:${h.taskState}${h.interrupted ? ":interrupted" : ""}`,
	);
	results[`${name}ChatsHoldNoHelper`] = !l.chats.some((e) =>
		l.helpers.some((h) => h.id === e.id),
	);
	return l;
};
const toolUsed = (name: string) =>
	c.eval<boolean>(
		`document.body.innerText.includes(${JSON.stringify(name)})`,
		false,
	);

try {
	await waitFor(c, COMPOSER, 60_000);
	await delay(2500);
	if (!values.continue) {
		// A fresh page: a relaunched app opens on the chat it had.
		const { origin } = JSON.parse(
			readFileSync(join(out, "stack.json"), "utf8"),
		);
		await c.send("Page.navigate", { url: origin });
		await delay(4000);
		await waitFor(c, COMPOSER, 60_000);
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
		await clickText(
			c,
			"[data-local-source] [data-model-option]",
			String(values.model),
		);
		await delay(600);
		await press(c, { key: "Escape", code: "Escape", vk: 27 });
		await waitFor(
			c,
			`document.querySelector('[data-kind=local-folder]')`,
			10_000,
		);
	}

	if (steps.has("reader")) {
		await sendText(
			c,
			`Use the ${tool} tool to start a read-only researcher helper titled 'Count files' with this brief: 'List the entries in the repository root folder (names only) and reply with only how many there are.' Do not wait for it. When its report arrives, reply with exactly: HELPER-COUNT:<number>`,
		);
		await waitFor(c, `location.pathname.includes('/thread/')`, 20_000);
		results.chatUrl = await c.eval<string>("location.pathname", false);
		results.readerAnswered = await assistantSays(
			c,
			String.raw`/HELPER-COUNT:\s*\d+/`,
			360_000,
		);
		results.readerReply = (await lastAssistant(c)).slice(0, 120);
		results.readerUsedAgentTool = await toolUsed(tool);
		await record("reader");
		await shot("1-reader");
	}
	if (steps.has("writer")) {
		await sendText(
			c,
			`Now use the ${tool} tool to start a writer helper titled 'Make file' with this brief: 'Create a file named helper-made.txt in your checkout containing the single line hello-from-helper, then report the file name.' Do not wait for it. When its report arrives, reply with exactly: WRITER-DONE`,
		);
		results.writerDone = await assistantSays(
			c,
			String.raw`/WRITER-DONE/`,
			420_000,
		);
		await record("writer");
		await shot("2-writer");
	}
	if (steps.has("parallel")) {
		await sendText(
			c,
			`Use the ${tool} tool twice, in the same message, to start two read-only researcher helpers without waiting: one titled 'Alpha' with the brief 'Reply with exactly: ALPHA-OK', one titled 'Beta' with the brief 'Reply with exactly: BETA-OK'. When both reports have arrived, reply with exactly: BOTH:ALPHA-OK,BETA-OK`,
		);
		results.parallelAnswered = await assistantSays(
			c,
			String.raw`/BOTH:\s*ALPHA-OK,\s*BETA-OK/`,
			420_000,
		);
		const l = await record("parallel");
		results.parallelHelperCount = l.helpers.length;
		await shot("3-parallel");
	}
	if (steps.has("send")) {
		await sendText(
			c,
			`Use the ${tool} tool to start a read-only researcher helper titled 'Slow' with the brief: 'Run the shell command sleep 25 and then reply with exactly: SLOW-DONE'. Do not wait for it. Then use the agent_send tool (named like the ${tool} tool, ending in agent_send) to send it the message 'After that, also add the word PINEAPPLE to your reply.' Then reply with exactly: SENT`,
		);
		results.sendAnswered = await assistantSays(c, String.raw`/SENT/`, 240_000);
		await delay(40_000);
		const l = await record("send");
		const slow = l.helpers.find((h) => h.title.includes("Slow"));
		results.sendHelperText = slow ? (await textOf(slow.id)).slice(0, 600) : "";
		results.sendMessageReachedHelper = /PINEAPPLE/.test(
			String(results.sendHelperText),
		);
		await shot("4-send");
	}
	if (steps.has("stop")) {
		await sendText(
			c,
			`Use the ${tool} tool to start a read-only researcher helper titled 'Sleeper' with the brief 'Run the shell command sleep 117 and then reply with exactly: SLEPT'. Do not wait for it.`,
		);
		results.stopSleeperStarted = await (async () => {
			for (let i = 0; i < 120; i++) {
				if (sleepers("sleep 117").length) return true;
				await delay(1000);
			}
			return false;
		})();
		await shot("5a-helper-running");
		results.stopClicked = await c.eval<boolean>(
			`(() => { const b = document.querySelector('button[aria-label="Stop"]'); if (!b) return false; b.click(); return true; })()`,
			false,
		);
		results.stopEnded = await waitFor(
			c,
			`!document.querySelector('button[aria-label="Stop"]')`,
			30_000,
		);
		await delay(12_000);
		results.stopSleepersAfter = sleepers("sleep 117").length;
		await record("stop");
		await shot("5b-after-stop");
	}
	if (steps.has("slowstart")) {
		// For a kill: a helper that is still running when the app is killed from outside.
		await sendText(
			c,
			`Use the ${tool} tool to start a read-only researcher helper titled 'Doomed' with the brief 'Run the shell command sleep 118 and then reply with exactly: DOOMED'. Do not wait for it.`,
		);
		results.slowSleeperStarted = await (async () => {
			for (let i = 0; i < 120; i++) {
				if (sleepers("sleep 118").length) return true;
				await delay(1000);
			}
			return false;
		})();
		results.slowRunningHelpers = (await listed()).helpers.map(
			(h) => `${h.role}:${h.taskState}`,
		);
	}
	if (steps.has("afterkill")) {
		// After the app was killed and started again with --keep: the helper is interrupted, nothing restarted.
		await delay(15_000);
		const l = await record("afterkill");
		results.afterKillSleepers = sleepers("sleep 118").length;
		results.afterKillInterrupted = l.helpers.some((h) => h.interrupted);
		await shot("6-afterkill");
	}
	if (steps.has("limit")) {
		await sendText(
			c,
			`Use the ${tool} tool to start a read-only researcher helper titled 'Nester' with this brief: 'Use the ${tool} tool to start a writer helper titled Inner with the brief: create x.txt. Then reply with exactly the full error text the tool gave you, prefixed by NESTER-SAYS:'. Do not wait for it. When its report arrives, repeat its reply to me exactly.`,
		);
		results.limitAnswered = await assistantSays(
			c,
			String.raw`/NESTER-SAYS/`,
			420_000,
		);
		results.limitReply = (await lastAssistant(c)).slice(0, 300);
		await record("limit");
		await shot("7-limit");
	}
	results.finalList = await listed();
	finish(0);
} catch (error) {
	results.failure = String(error).slice(0, 400);
	await shot("failure");
	try {
		results.finalList = await listed();
	} catch {
		// the page is gone
	}
	finish(1);
}
