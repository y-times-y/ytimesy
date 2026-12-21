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
} else if (step === "askc") {
	// ask, with the page's console lines printed (the local-send decline reason is logged there).
	const logs: string[] = [];
	await c.send("Runtime.enable");
	c.on?.("Runtime.consoleAPICalled", (p: { args?: { value?: unknown }[] }) => {
		logs.push((p.args ?? []).map((a) => String(a.value ?? "")).join(" "));
	});
	console.log("sent:", await sendText(c, rest[0] ?? ""));
	const done = await turnDone(c, Number(rest[2] ?? 120) * 1000);
	console.log("done:", done);
	console.log(
		"CONSOLE:",
		logs
			.filter((l) => /local|declin|send/i.test(l))
			.slice(-8)
			.join(" || "),
	);
	console.log("ANSWER:", flat(await lastAssistant(c)).slice(0, 600));
	console.log("shot:", await shot(c, rest[1] ?? "askc"));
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
	console.log(
		flat(await text(c, Number(rest[0] ?? 4000))).slice(
			-Number(rest[0] ?? 4000),
		),
	);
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
} else if (step === "pickmodel") {
	// pickmodel <tab: Claude Code|Codex> <option text>: the composer's model picker.
	const [tab, option] = [rest[0] ?? "Claude Code", rest[1] ?? ""];
	await c.eval(
		`(() => { const b = [...document.querySelectorAll('button')].filter(e => /GPT-|Claude|Sonnet|Opus|Haiku/.test(e.textContent || '') && !e.closest('[role=dialog]')).pop(); b?.click(); })()`,
		false,
	);
	await delay(1000);
	await c.eval(
		`(() => { const t = [...document.querySelectorAll('button')].find(e => (e.getAttribute('aria-label') || '') === ${JSON.stringify(tab)}); t?.click(); })()`,
		false,
	);
	await delay(1000);
	const picked = await c.eval<string>(
		`(() => { const o = [...document.querySelectorAll('[data-model-option]')].find(e => (e.textContent || '').includes(${JSON.stringify(option)})); if (!o) return 'none: ' + [...document.querySelectorAll('[data-model-option]')].map(e => e.textContent.trim().slice(0, 24)).join(','); o.click(); return o.textContent.trim().slice(0, 40); })()`,
		false,
	);
	await delay(800);
	console.log("picked:", picked);
	console.log("shot:", await shot(c, rest[2] ?? "pickmodel"));
} else if (step === "text") {
	console.log(flat(await text(c, Number(rest[0] ?? 3000))));
	console.log("shot:", await shot(c, rest[1] ?? "text"));
} else if (step === "js") {
	console.log(JSON.stringify(await c.eval(rest[0] ?? "1")));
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
