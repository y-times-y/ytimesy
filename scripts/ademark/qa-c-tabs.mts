// QA matrix C: walk the Settings dialog's tabs with real mouse clicks; prints each tab's text.
import { setTimeout as delay } from "node:timers/promises";
import { attach, shot } from "./qa-c-lib";

const c = await attach();
const tabs = process.argv.slice(2);
for (const t of tabs) {
	const pos = await c.eval<{ x: number; y: number } | null>(
		`(() => { const el = [...document.querySelectorAll('*')].filter(e => (e.textContent||'').trim() === ${JSON.stringify(t)}).pop(); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
		false,
	);
	if (!pos) {
		console.log(`## ${t}: tab not found`);
		continue;
	}
	for (const type of ["mousePressed", "mouseReleased"])
		await c.send("Input.dispatchMouseEvent", {
			type,
			...pos,
			button: "left",
			clickCount: 1,
		});
	await delay(1500);
	const body = await c.eval<string>(
		`(() => { return (document.body.innerText || '').replace(/\\n+/g, ' | ').slice(0, 1500); })()`,
		false,
	);
	const f = await shot(c, `s3-${t.replace(/ /g, "-")}`);
	console.log(
		`## ${t} (${f}): ${body.slice(body.indexOf("Support") + 9, body.indexOf("Support") + 700)}`,
	);
}
process.exit(0);
