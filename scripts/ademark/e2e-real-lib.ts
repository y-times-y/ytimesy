// Shared driving helpers of the real-model end-to-end proof
// (scripts/ademark/e2e-real.ts): CDP page driving, timings, DOM reads.
import { writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { Cdp } from "./lib";

export const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"], textarea[placeholder^="Ask"], textarea')`;
export const nowMs = () => Number(process.hrtime.bigint()) / 1e6;

export async function attachTo(port: number) {
	const list = (await (
		await fetch(`http://127.0.0.1:${port}/json`)
	).json()) as { type: string; webSocketDebuggerUrl: string }[];
	const page = list.find((t) => t.type === "page");
	if (!page) throw new Error("no page");
	const c = await Cdp.connect(page.webSocketDebuggerUrl);
	await c.send("Network.enable");
	return c;
}

export async function waitFor(c: Cdp, expression: string, timeoutMs = 30_000) {
	const end = Date.now() + timeoutMs;
	for (;;) {
		try {
			if (await c.eval<boolean>(`Boolean(${expression})`, false)) return true;
		} catch {
			// navigating
		}
		if (Date.now() > end) return false;
		await delay(50);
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
export const enter = async (c: Cdp) => {
	await c.eval(`${COMPOSER}?.focus()`, false);
	await press(c, { key: "Enter", code: "Enter", vk: 13 });
};

export async function clickText(c: Cdp, selector: string, needle: string) {
	return c.eval<boolean>(
		`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => (e.textContent||'').trim().includes(${JSON.stringify(needle)})); if (!el) return false; el.click(); return true; })()`,
		false,
	);
}

export async function shot(c: Cdp, file: string) {
	const { data } = await c.send<{ data: string }>("Page.captureScreenshot", {
		format: "png",
	});
	writeFileSync(file, Buffer.from(data, "base64"));
}

export const bodyText = (c: Cdp) =>
	c.eval<string>("document.body.innerText", false);
