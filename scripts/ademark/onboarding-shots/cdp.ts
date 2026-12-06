// A one-shot CDP tool for the onboarding screenshots (page screenshots only, never the screen).
//   node --import tsx scripts/ademark/onboarding-shots/cdp.ts <port> shot <name> [width height]
//   node --import tsx scripts/ademark/onboarding-shots/cdp.ts <port> eval '<js>'
//   node --import tsx scripts/ademark/onboarding-shots/cdp.ts <port> click '<css>' ['<text>']
//   node --import tsx scripts/ademark/onboarding-shots/cdp.ts <port> type '<css>' '<text>'
//   node --import tsx scripts/ademark/onboarding-shots/cdp.ts <port> text      (visible text of the page)
// Shots go to $SHOTS (default /private/tmp/claude-501/ob/shots) as <name>.png. The app runs hidden, which
// draws no frames, so small screenshots are pumped while the page settles and the real one is taken last.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Cdp } from "../lib";

const [port, command, ...rest] = process.argv.slice(2) as string[];
const shots = process.env.SHOTS ?? "/private/tmp/claude-501/ob/shots";
mkdirSync(shots, { recursive: true });
const list = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as {
	type: string;
	url: string;
	webSocketDebuggerUrl: string;
}[];
const page = list.find((t) => t.type === "page");
if (!page) throw new Error("no page");
const c = await Cdp.connect(page.webSocketDebuggerUrl);

async function pump(ms: number) {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		await c
			.send("Page.captureScreenshot", {
				format: "jpeg",
				quality: 1,
				clip: { x: 0, y: 0, width: 8, height: 8, scale: 0.1 },
				fromSurface: true,
			})
			.catch(() => undefined);
		await delay(250);
	}
}

if (command === "shot") {
	const [name, w = "1440", h = "900"] = rest as string[];
	await c.send("Emulation.setDeviceMetricsOverride", {
		width: Number(w),
		height: Number(h),
		deviceScaleFactor: 2,
		mobile: false,
	});
	await pump(Number(process.env.SETTLE ?? 1200));
	const r = await c.send("Page.captureScreenshot", {
		format: "png",
		fromSurface: true,
	});
	writeFileSync(join(shots, `${name}.png`), Buffer.from(r.data, "base64"));
	console.log(`shot ${name} ${w}x${h}`);
} else if (command === "js") {
	console.log(JSON.stringify(await c.eval(rest[0] as string)));
} else if (command === "text") {
	console.log(await c.eval("document.body.innerText"));
} else if (command === "click") {
	const [selector, raw = ""] = rest as string[];
	// A text starting with "=" must match the whole label.
	const exact = raw.startsWith("=");
	const text = exact ? raw.slice(1) : raw;
	console.log(
		await c.eval(
			`(() => { const els = [...document.querySelectorAll(${JSON.stringify(selector)})].filter(e => !${JSON.stringify(text)} || ${exact ? "(e.textContent||'').trim() === " : "(e.textContent||'').trim().includes("}${JSON.stringify(text)}${exact ? "" : ")"}); const el = ${exact ? "els[els.length-1]" : "els[0]"}; if (!el) return 'not found'; el.click(); return 'clicked ' + els.length; })()`,
			false,
		),
	);
	await pump(400);
} else if (command === "mclick") {
	// A real mouse click at the centre of the first match (text: "=" for an exact label).
	const [selector, raw = ""] = rest as string[];
	const exact = raw.startsWith("=");
	const text = exact ? raw.slice(1) : raw;
	const box = await c.eval<{ x: number; y: number } | null>(
		`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => !${JSON.stringify(text)} || ${exact ? "(e.textContent||'').trim() === " : "(e.textContent||'').trim().includes("}${JSON.stringify(text)}${exact ? "" : ")"}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
		false,
	);
	if (!box) console.log("not found");
	else {
		for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
			await c.send("Input.dispatchMouseEvent", {
				type,
				x: box.x,
				y: box.y,
				button: "left",
				clickCount: 1,
			});
		console.log(`clicked at ${Math.round(box.x)},${Math.round(box.y)}`);
	}
	await pump(400);
} else if (command === "escape") {
	for (const type of ["rawKeyDown", "keyUp"])
		await c.send("Input.dispatchKeyEvent", {
			type,
			key: "Escape",
			code: "Escape",
			windowsVirtualKeyCode: 27,
		});
	await pump(300);
} else if (command === "type") {
	const [selector, text] = rest as string[];
	await c.eval(
		`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); })()`,
		false,
	);
	await c.send("Input.insertText", { text });
	await pump(300);
}
c.close();
process.exit(0);
