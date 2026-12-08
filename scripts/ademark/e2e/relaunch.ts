// Quit-and-relaunch and kill -9 mid-turn on the profile move-to-cloud.ts left
// (local-first on, encrypted store, hidden, scripted slow model):
//   node --import tsx scripts/ademark/e2e/relaunch.ts --out <stack out dir> [--port 49220]
// Needs stack.ts running in <out>, ADEMARK_APP / ADEMARK_APP_DIR (unpackaged).
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { Cdp, launch, pageTarget } from "../lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "49220" },
	},
});
const out = resolve(values.out as string);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	modelUrl: string;
};
const work = join(out, "move");
const port = Number(values.port);
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"]')`;
const results: Record<string, unknown> = {};

const start = () =>
	launch({
		profile: join(work, "profile"),
		origin: stack.origin,
		port,
		home: join(work, "home"),
		modelUrl: stack.modelUrl,
		extraEnv: {
			YTIMESY_LOCAL_FIRST: "*",
			YTIMESY_DEV_AUTO_RECOVERY_FILE: join(work, "recovery.txt"),
			YTIMESY_DEV_AUTO_CONFIRM: "1",
			YTIMESY_DEV_HIDE_WINDOW: "1",
		},
	});
async function attach() {
	const t = await pageTarget(port, 90_000, (u) => u.startsWith(stack.origin));
	return Cdp.connect(t.webSocketDebuggerUrl);
}
async function waitFor(c: Cdp, expr: string, ms = 60_000) {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (await c.eval<boolean>(`Boolean(${expr})`, false).catch(() => false))
			return true;
		await delay(250);
	}
	return false;
}
async function chats(c: Cdp) {
	for (let i = 0; i < 40; i++) {
		try {
			return await c.eval<{ id: string; title?: string; state?: string }[]>(
				`window.ytimesyDesktop.chats.list().then(r => (r.chats||[]).map(x => ({id:x.id,title:x.title,state:x.state})))`,
			);
		} catch {
			await delay(500);
		}
	}
	throw new Error("chats bridge never answered");
}

let app = start();
let c = await attach();
await waitFor(c, `window.ytimesyDesktop?.chats`);
await delay(4000);
const before = await chats(c);
results.chatsBefore = before.length;
// A turn that takes a minute: the model holds its answer.
writeFileSync(join(out, "model-delay-ms"), "60000");
writeFileSync(join(out, "model-script.json"), "{}");
const sendAndWait = async () => {
	await c.send("Input.dispatchKeyEvent", {
		type: "rawKeyDown",
		key: "O",
		code: "KeyO",
		windowsVirtualKeyCode: 79,
		modifiers: 12,
	});
	await c.send("Input.dispatchKeyEvent", {
		type: "keyUp",
		key: "O",
		code: "KeyO",
		windowsVirtualKeyCode: 79,
		modifiers: 12,
	});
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
	await c.send("Input.dispatchKeyEvent", {
		type: "rawKeyDown",
		key: "Escape",
		code: "Escape",
		windowsVirtualKeyCode: 27,
	});
	await c.send("Input.dispatchKeyEvent", {
		type: "keyUp",
		key: "Escape",
		code: "Escape",
		windowsVirtualKeyCode: 27,
	});
	await c.eval(`${COMPOSER}.focus()`, false);
	await c.send("Input.insertText", {
		text: "KILL-TEST message before the crash",
	});
	await delay(400);
	for (const type of ["rawKeyDown", "keyUp"])
		await c.send("Input.dispatchKeyEvent", {
			type,
			key: "Enter",
			code: "Enter",
			windowsVirtualKeyCode: 13,
		});
	return waitFor(
		c,
		`document.body.innerText.includes('KILL-TEST message before the crash')`,
		20_000,
	);
};
results.sentShown = await sendAndWait();
await delay(5000);
const mid = await chats(c);
results.chatsMidTurn = mid.length;
results.midTurnStates = mid.map((x) => x.state);
// kill -9 while the turn is running.
app.kill();
c.close();
await delay(3000);
app = start();
c = await attach();
await waitFor(c, `window.ytimesyDesktop?.chats`);
await delay(6000);
const after = await chats(c);
results.chatsAfterKill9 = after.length;
results.afterStates = after.map((x) => x.state);
results.killedChatStillThere = after.some((x) =>
	mid.some((m) => m.id === x.id && !before.some((b) => b.id === m.id)),
);
results.messageKept = await c
	.eval<boolean>(
		`window.ytimesyDesktop.chats.detail({id:${JSON.stringify(mid.find((m) => !before.some((b) => b.id === m.id))?.id)}}).then(d => JSON.stringify(d).includes('KILL-TEST message')).catch(e => String(e))`,
	)
	.catch((e) => String(e));
results.storeOpensAfterKill9 = after.length >= before.length;
// Normal quit and relaunch.
await app.quit();
c.close();
await delay(2000);
app = start();
c = await attach();
await waitFor(c, `window.ytimesyDesktop?.chats`);
await delay(5000);
const again = await chats(c);
results.chatsAfterQuit = again.length;
results.nothingLost = again.length >= after.length;
console.log(JSON.stringify(results, null, 1));
await app.quit();
process.exit(0);
