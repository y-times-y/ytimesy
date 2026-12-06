// Shared CDP driving helpers for the second end-to-end pass (hidden app, own ports).
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { Cdp } from "../lib";

export const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"]')`;

export async function waitFor(c: Cdp, expression: string, timeoutMs = 30_000) {
	const end = Date.now() + timeoutMs;
	for (;;) {
		try {
			if (await c.eval<boolean>(`Boolean(${expression})`, false)) return true;
		} catch {
			// navigating
		}
		if (Date.now() > end) return false;
		await delay(100);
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
export async function clickText(c: Cdp, selector: string, needle: string) {
	return c.eval<boolean>(
		`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => (e.textContent||'').trim().includes(${JSON.stringify(needle)})); if (!el) return false; el.click(); return true; })()`,
		false,
	);
}
export async function chooseLocal(c: Cdp) {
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
	await waitFor(c, `document.querySelector('[data-kind=local-folder]')`);
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
}
export async function sendText(c: Cdp, message: string) {
	const shown = `document.body.innerText.includes(${JSON.stringify(message)})`;
	for (let attempt = 0; attempt < 6; attempt++) {
		await waitFor(c, COMPOSER, 15_000);
		await c.eval(`${COMPOSER}.focus()`, false);
		if ((await c.eval<string>(`${COMPOSER}.value`, false)) !== message) {
			await c.eval(`${COMPOSER}.select()`, false);
			await c.send("Input.insertText", { text: message });
			await delay(300);
			if ((await c.eval<string>(`${COMPOSER}.value`, false)) !== message)
				continue;
		}
		await c.eval(`${COMPOSER}?.focus()`, false);
		await press(c, { key: "Enter", code: "Enter", vk: 13 });
		if (await waitFor(c, shown, 3000)) return true;
	}
	return false;
}
export async function newChat(c: Cdp) {
	await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
}
/** A headless Chrome with its own profile on its own port (the "real browser"). */
export async function startChrome(profile: string, port: number) {
	mkdirSync(profile, { recursive: true });
	const child: ChildProcess = spawn(
		"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
		[
			"--headless=new",
			`--user-data-dir=${profile}`,
			`--remote-debugging-port=${port}`,
			"--no-first-run",
			"--window-size=1280,900",
			"about:blank",
		],
		{ stdio: "ignore" },
	);
	for (let i = 0; i < 60; i++) {
		const list = await fetch(`http://127.0.0.1:${port}/json`)
			.then(
				(r) =>
					r.json() as Promise<{ type: string; webSocketDebuggerUrl: string }[]>,
			)
			.catch(() => []);
		const page = list.find((x) => x.type === "page");
		if (page) return { child, ws: page.webSocketDebuggerUrl };
		await delay(250);
	}
	throw new Error("chrome did not start");
}
export const log = (file: string, line: unknown) =>
	writeFileSync(file, `${JSON.stringify(line)}\n`, { flag: "a" });

/** Attach to a page of an app or Chrome this pass started itself (its listener's command must be ours). */
export async function attachPort(port: number, origin?: string) {
	const { execFileSync } = await import("node:child_process");
	const pid = execFileSync(
		"lsof",
		["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"],
		{ encoding: "utf8" },
	)
		.split("\n")[0]
		?.trim();
	const command = execFileSync("ps", ["-o", "command=", "-p", String(pid)], {
		encoding: "utf8",
	});
	if (!/e2e2|Electron|Google Chrome|ytimesy\.app\//.test(command))
		throw new Error("not our app");
	const list = (await (
		await fetch(`http://127.0.0.1:${port}/json`)
	).json()) as { type: string; url: string; webSocketDebuggerUrl: string }[];
	const pages = list.filter(
		(x) => x.type === "page" && !x.url.startsWith("devtools"),
	);
	const t =
		(origin ? pages.find((x) => x.url.startsWith(origin)) : undefined) ??
		pages[0];
	if (!t) throw new Error("no page");
	const c = await Cdp.connect(t.webSocketDebuggerUrl);
	return c;
}
