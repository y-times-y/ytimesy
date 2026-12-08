// QA matrix C: one scripted step against the running hidden app.
//   node --import tsx scripts/ademark/qa-c-step.ts <step> [args...]
import { setTimeout as delay } from "node:timers/promises";
import {
	attach,
	clickText,
	lastAssistant,
	sendText,
	shot,
	stack,
	text,
	turnDone,
} from "./qa-c-lib";

const [step, ...rest] = process.argv.slice(2);
const c = await attach();
const flat = (s: string) => s.replace(/\n+/g, " | ");

if (step === "nav") {
	await c.send("Page.navigate", { url: `${stack.origin}${rest[0]}` });
	await delay(4000);
	console.log(flat(await text(c, 1500)));
	console.log("shot:", await shot(c, rest[1] ?? "nav"));
} else if (step === "chip") {
	const label = rest[0] ?? "What's running?";
	const t0 = Date.now();
	console.log("clicked:", await clickText(c, "button", label));
	const done = await turnDone(c, 240_000);
	console.log("done:", done, `${Math.round((Date.now() - t0) / 1000)}s`);
	console.log("ANSWER:", flat(await lastAssistant(c)).slice(0, 1500));
	console.log("shot:", await shot(c, rest[1] ?? "chip"));
} else if (step === "ask") {
	const t0 = Date.now();
	console.log("sent:", await sendText(c, rest[0] ?? ""));
	const done = await turnDone(c, Number(rest[2] ?? 240) * 1000);
	console.log("done:", done, `${Math.round((Date.now() - t0) / 1000)}s`);
	console.log("ANSWER:", flat(await lastAssistant(c)).slice(0, 2000));
	console.log("shot:", await shot(c, rest[1] ?? "ask"));
} else if (step === "disclose") {
	// Opens every 'Worked for ...' / tool-group disclosure on the page, then prints the page text.
	const opened = await c.eval<number>(
		`(() => { let n = 0; for (const el of document.querySelectorAll('button, summary, [role=button]')) { if (/^Worked for|^Ran |^Used |tool/i.test((el.textContent||'').trim()) && el.getAttribute('aria-expanded') !== 'true') { el.click(); n++; } } return n; })()`,
		false,
	);
	await delay(1200);
	// Then every tool card that failed, so its error text shows.
	await c.eval(
		`(() => { for (const el of [...document.querySelectorAll('*')].filter(e => (e.textContent||'').trim() === 'Failed' && e.children.length === 0)) { let p = el; for (let i = 0; i < 6 && p; i++) { if (p.tagName === 'BUTTON' || p.getAttribute('role') === 'button' || p.tagName === 'SUMMARY') { p.click(); break; } p = p.parentElement; } } })()`,
		false,
	);
	await delay(1200);
	console.log("opened:", opened);
	console.log(flat(await text(c, Number(rest[0] ?? 4000))).slice(-Number(rest[0] ?? 4000)));
	console.log("shot:", await shot(c, rest[1] ?? "disclose"));
} else if (step === "failcard") {
	// Opens a tool card whose status reads 'Failed' (the smallest element that holds the word) and prints its detail.
	const info = await c.eval<string>(
		`(() => { const hits = [...document.querySelectorAll('*')].filter(e => (e.textContent||'').trim() === 'Failed' && e.children.length === 0); const el = hits[0]; if (!el) return 'no failed card'; let p = el; for (let i = 0; i < 5 && p; i++) { if (p.tagName === 'BUTTON' || p.getAttribute('role') === 'button' || p.tagName === 'SUMMARY') { p.click(); return 'clicked ' + p.tagName; } p = p.parentElement; } el.click(); return 'clicked leaf'; })()`,
		false,
	);
	await delay(1500);
	console.log(info);
	console.log(flat(await text(c, 5000)).slice(-2500));
	console.log("shot:", await shot(c, rest[0] ?? "failcard"));
} else if (step === "text") {
	console.log(flat(await text(c, Number(rest[0] ?? 3000))));
	console.log("shot:", await shot(c, rest[1] ?? "text"));
} else if (step === "js") {
	console.log(JSON.stringify(await c.eval(rest[0] ?? "1", false)));
} else if (step === "click") {
	console.log(
		"clicked:",
		await clickText(c, rest[0] ?? "button", rest[1] ?? ""),
	);
	await delay(1500);
	console.log(flat(await text(c, Number(rest[2] ?? 1500))));
	console.log("shot:", await shot(c, rest[3] ?? "click"));
}
process.exit(0);
