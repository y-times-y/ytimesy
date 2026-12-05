// Second end-to-end pass: Settings > This computer in the desktop app (profile made by setup-app.ts or a proof's own).
//   node --import tsx scripts/ademark/e2e2/settings-tab.ts --out <stack out> --work <profile dir parent> [--port 49600]
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { Cdp, launch, pageTarget } from "../lib";
import { COMPOSER, press, waitFor } from "./drive";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		work: { type: "string" },
		port: { type: "string", default: "49600" },
	},
});
const out = resolve(values.out as string);
const work = resolve(values.work as string);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	modelUrl: string;
};
const app = launch({
	profile: join(work, "profile"),
	origin: stack.origin,
	port: Number(values.port),
	home: join(work, "home"),
	modelUrl: stack.modelUrl,
	extraEnv: {
		YTIMESY_LOCAL_FIRST: "*",
		YTIMESY_DEV_AUTO_RECOVERY_FILE: join(work, "recovery.txt"),
		YTIMESY_DEV_AUTO_CONFIRM: "1",
		YTIMESY_DEV_HIDE_WINDOW: "1",
	},
});
const results: Record<string, unknown> = {};
try {
	const target = await pageTarget(Number(values.port), 90_000);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await waitFor(c, COMPOSER, 60_000);
	await delay(2500);
	await press(c, { key: ",", code: "Comma", vk: 188, modifiers: 4 });
	await delay(1500);
	results.tabs = await c.eval(
		`[...document.querySelectorAll('[role=tab],[role=tablist] button,nav button,nav a')].map(e => e.textContent.trim()).filter(Boolean).slice(0, 40)`,
	);
	results.clicked = await c.eval<boolean>(
		`(() => { const b=[...document.querySelectorAll('button,a,[role=tab]')].filter(e=>/^This computer$/.test((e.textContent||'').trim())).pop(); if(!b) return false; b.click(); return true })()`,
		false,
	);
	await waitFor(c, `document.querySelector('[data-kind=local-setup]')`, 20_000);
	await delay(1500);
	const { data } = await c.send<{ data: string }>("Page.captureScreenshot", {
		format: "png",
	});
	writeFileSync(join(work, "settings-tab.png"), Buffer.from(data, "base64"));
	results.footer = await c.eval<string | null>(
		`(() => { const p = document.querySelector('.local-footer p'); return p ? p.innerText + ' | title=' + p.title : null })()`,
		false,
	);
	results.setupText = await c.eval<string | null>(
		`document.querySelector('[data-kind=local-setup]')?.innerText?.slice(0, 1200) ?? null`,
	);
	c.close();
} catch (error) {
	results.error = String(error);
} finally {
	app.kill();
}
console.log(JSON.stringify(results, null, 1));
process.exit(0);
