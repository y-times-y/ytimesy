// Diagnostic: when does the new-chat composer first appear, and when does it
// stop being replaced? Records every time the composer textarea is added or
// removed, page navigations, and the long tasks around them, from process spawn.
// Hidden development Electron only (see README "Never show a window").
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/composer-stability.ts --out <dir> [--runs 2] [--cold]
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
	Cdp,
	clearAppCaches,
	copyProfile,
	launch,
	now,
	pageTarget,
} from "./lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "48990" },
		runs: { type: "string", default: "2" },
		cold: { type: "boolean", default: false },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	modelUrl: string;
};
const profile = join(out, "profile-composer-stability");
const SCRIPT = `(() => {
	const log = (window.__log = []);
	const t = () => Math.round(performance.timeOrigin + performance.now());
	const COMPOSER = 'textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"]';
	let had = null;
	const check = () => {
		const el = document.querySelector(COMPOSER);
		if (el !== had) { log.push([t(), el ? 'composer-added' : 'composer-removed']); had = el; }
	};
	new MutationObserver(check).observe(document, { childList: true, subtree: true });
	new PerformanceObserver((l) => { for (const e of l.getEntries()) log.push([Math.round(performance.timeOrigin + e.startTime), 'longtask ' + Math.round(e.duration) + 'ms']); }).observe({ type: 'longtask', buffered: true });
	new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.name === 'first-contentful-paint') log.push([Math.round(performance.timeOrigin + e.startTime), 'fcp']); }).observe({ type: 'paint', buffered: true });
	addEventListener('DOMContentLoaded', () => log.push([t(), 'DOMContentLoaded']));
	addEventListener('load', () => log.push([t(), 'load']));
	addEventListener('pagehide', () => log.push([t(), 'pagehide']));
})()`;

for (let run = 0; run < Number(values.runs); run++) {
	copyProfile(join(out, "profile-base"), profile);
	if (values.cold) clearAppCaches(profile);
	const port = Number(values.port) + run;
	const wall0 = Date.now();
	const app = launch({
		profile,
		origin: stack.origin,
		port,
		home: join(out, "home"),
		modelUrl: stack.modelUrl,
	});
	void now;
	const target = await pageTarget(port, 90_000);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Page.enable");
	await c.send("Page.addScriptToEvaluateOnNewDocument", { source: SCRIPT });
	const frames: [number, string][] = [];
	c.on(
		"Page.frameNavigated",
		(p: { frame: { url: string; parentId?: string } }) => {
			if (!p.frame.parentId)
				frames.push([Date.now(), `navigated ${new URL(p.frame.url).pathname}`]);
		},
	);
	await c.eval(SCRIPT, false);
	// Type one key as soon as the composer takes it, then watch whether it is kept.
	const COMPOSER_JS = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"]')`;
	let typedAt = 0;
	let lastValue = "";
	const stopAt = Date.now() + 9000;
	while (Date.now() < stopAt) {
		const value = await c
			.eval<string | null>(`${COMPOSER_JS}?.value ?? null`, false)
			.catch(() => null);
		if (!typedAt && value !== null) {
			await c.eval(`${COMPOSER_JS}.focus()`, false);
			for (const type of ["keyDown", "keyUp"])
				await c.send("Input.dispatchKeyEvent", {
					type,
					key: "x",
					code: "KeyX",
					...(type === "keyDown" ? { text: "x" } : {}),
					windowsVirtualKeyCode: 88,
				});
			typedAt = Date.now();
			frames.push([typedAt, "typed x"]);
		}
		if (typedAt && (value ?? "") !== lastValue) {
			lastValue = value ?? "";
			frames.push([Date.now(), `value now ${JSON.stringify(lastValue)}`]);
		}
		await delay(20);
	}
	const log = (await c.eval<[number, string][]>("window.__log", false)) ?? [];
	const all = [...log, ...frames].sort((a, b) => a[0] - b[0]);
	console.log(
		`run ${run}${values.cold ? " (cold caches)" : ""}, ms from spawn:`,
	);
	for (const [at, what] of all) console.log(`  ${at - wall0}\t${what}`);
	c.close();
	await app.quit();
}
