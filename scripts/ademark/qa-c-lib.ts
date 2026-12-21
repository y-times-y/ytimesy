// QA matrix C: shared driving helpers over the hidden app's CDP port (page screenshots only).
import {
	appendFileSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Cdp } from "./lib";

export const OUT = process.env.QA_OUT ?? "/tmp/qa-c";
export const SHOTS = join(OUT, "shots");
mkdirSync(SHOTS, { recursive: true });
export const stack = JSON.parse(
	readFileSync(join(OUT, "stack.json"), "utf8"),
) as { origin: string; cookie: string; databaseUrl: string; threads: string[] };
export const PORT = Number(process.env.QA_PORT ?? 19620);

export async function attach() {
	const list = (await (
		await fetch(`http://127.0.0.1:${PORT}/json`)
	).json()) as { type: string; url: string; webSocketDebuggerUrl: string }[];
	const page =
		list.find((t) => t.type === "page" && t.url.startsWith(stack.origin)) ??
		list.find((t) => t.type === "page");
	if (!page) throw new Error("no page");
	const c = await Cdp.connect(page.webSocketDebuggerUrl);
	await c.send("Network.enable");
	return c;
}

export const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"], textarea[placeholder^="Message"], textarea[placeholder^="Describe"], textarea')`;

export async function waitFor(c: Cdp, expression: string, timeoutMs = 30_000) {
	const end = Date.now() + timeoutMs;
	for (;;) {
		try {
			if (await c.eval<boolean>(`Boolean(${expression})`, false)) return true;
		} catch {
			// navigating
		}
		if (Date.now() > end) return false;
		await delay(150);
	}
}

export async function press(
	c: Cdp,
	o: { key: string; code: string; vk: number; modifiers?: number },
) {
	for (const type of ["rawKeyDown", "keyUp"])
		await c.send("Input.dispatchKeyEvent", {
			type,
			key: o.key,
			code: o.code,
			windowsVirtualKeyCode: o.vk,
			modifiers: o.modifiers ?? 0,
		});
}

export async function shot(c: Cdp, name: string) {
	try {
		const { data } = await Promise.race([
			c.send<{ data: string }>("Page.captureScreenshot", { format: "png" }),
			delay(10_000).then(() => {
				throw new Error("screenshot timed out");
			}),
		]);
		writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(data, "base64"));
		return `${name}.png`;
	} catch (error) {
		console.error(`[qa] shot ${name} skipped: ${String(error).slice(0, 80)}`);
		return null;
	}
}

export const text = (c: Cdp, n = 6000) =>
	c.eval<string>(`document.body.innerText.slice(0, ${n})`, false);

export const lastAssistant = (c: Cdp) =>
	c.eval<string>(
		`(() => { const a = [...document.querySelectorAll('[data-role=assistant]')]; return a.length ? a[a.length-1].innerText : ''; })()`,
		false,
	);
export const isRunning = (c: Cdp) =>
	c.eval<boolean>(
		`Boolean(document.querySelector('button[aria-label="Stop"]'))`,
		false,
	);

export async function sendText(c: Cdp, message: string) {
	for (let attempt = 0; attempt < 8; attempt++) {
		try {
			await waitFor(c, COMPOSER, 15_000);
			await c.eval(`${COMPOSER}?.focus()`, false);
			if ((await c.eval<string>(`${COMPOSER}?.value`, false)) !== message) {
				await c.eval(`${COMPOSER}?.select()`, false);
				await c.send("Input.insertText", { text: message });
				await delay(300);
				if ((await c.eval<string>(`${COMPOSER}?.value`, false)) !== message)
					continue;
			}
			await c.eval(`${COMPOSER}?.focus()`, false);
			await press(c, { key: "Enter", code: "Enter", vk: 13 });
			if (await waitFor(c, `(${COMPOSER}?.value ?? "") === ""`, 3000))
				return true;
		} catch {
			await delay(500);
		}
	}
	return false;
}

/** Waits for a turn to be over: the Stop button gone and the text stable. */
export async function turnDone(c: Cdp, timeoutMs = 240_000) {
	const end = Date.now() + timeoutMs;
	// It must first start (or have finished instantly).
	await delay(1500);
	let quiet = 0;
	while (Date.now() < end) {
		const running = await isRunning(c).catch(() => true);
		if (!running) {
			quiet++;
			if (quiet >= 3) return true;
		} else quiet = 0;
		await delay(1000);
	}
	return false;
}

export async function clickText(c: Cdp, selector: string, needle: string) {
	return c.eval<boolean>(
		`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => (e.textContent||'').trim().includes(${JSON.stringify(needle)})); if (!el) return false; el.click(); return true; })()`,
		false,
	);
}

export const results: Record<string, unknown> = {};
/** One matrix row: PASS, FAIL or BLOCKED with a one-line evidence and screenshot names. */
export function row(
	id: string,
	title: string,
	status: "PASS" | "FAIL" | "BLOCKED",
	evidence: string,
	shots: (string | null)[] = [],
) {
	const line = {
		id,
		title,
		status,
		evidence,
		shots: shots.filter(Boolean),
		at: new Date().toISOString(),
	};
	appendFileSync(join(OUT, "rows.jsonl"), `${JSON.stringify(line)}\n`);
	console.log(`[row ${id}] ${status}: ${evidence}`);
}

import pg from "pg";
export async function db<T = Record<string, unknown>>(
	sql: string,
	params: unknown[] = [],
) {
	const client = new pg.Client({ connectionString: stack.databaseUrl });
	await client.connect();
	try {
		return (await client.query(sql, params)).rows as T[];
	} finally {
		await client.end();
	}
}
