// QA smoke: tell a local chat a fact (real Codex via e2e-real-app.ts), recall it in a NEW chat. Tiny prompts.
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
	attachTo,
	COMPOSER,
	clickText,
	enter,
	press,
	waitFor,
} from "./e2e-real-lib";

const out = resolve(process.argv[2]);
const shots = join(out, "shots-memory");
mkdirSync(shots, { recursive: true });
const c = await attachTo(19450);
const r: Record<string, unknown> = {};
async function newChat() {
	await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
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
	await waitFor(c, `document.querySelector('[data-model-option]')`, 15000);
	await clickText(c, "[data-local-source] [data-model-option]", "GPT-6.2 Sol");
	await delay(500);
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	await waitFor(c, `document.querySelector('[data-kind=local-folder]')`, 10000);
}
async function send(text: string) {
	for (let a = 0; a < 8; a++) {
		await waitFor(c, COMPOSER, 15000);
		await c.eval(`${COMPOSER}.focus()`, false);
		await c.send("Input.insertText", { text });
		await delay(300);
		if ((await c.eval<string>(`${COMPOSER}.value`, false)) !== text) {
			await c.eval(`${COMPOSER}.select()`, false);
			continue;
		}
		await enter(c);
		return;
	}
}
const shot = async (n: string) => {
	const { data } = await c.send<{ data: string }>("Page.captureScreenshot", {
		format: "png",
	});
	writeFileSync(join(shots, `${n}.png`), Buffer.from(data, "base64"));
};
await delay(2500);
await newChat();
await send(
	"Remember for this project: the release codename is ZEBRA-4417. Save it to memory, then reply with exactly: saved",
);
r.saved = await waitFor(
	c,
	`[...document.querySelectorAll('[data-role=assistant]')].some(e => /saved/i.test(e.innerText))`,
	180000,
);
await delay(4000);
await shot("1-write");
await newChat();
await send(
	"What is the release codename for this project? Reply with only the codename.",
);
r.recalled = await waitFor(
	c,
	`[...document.querySelectorAll('[data-role=assistant]')].some(e => /ZEBRA-4417/.test(e.innerText))`,
	180000,
);
await shot("2-recall");
console.log(JSON.stringify(r));
process.exit(0);
