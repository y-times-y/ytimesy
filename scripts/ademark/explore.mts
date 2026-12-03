import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Cdp, copyProfile, launch, pageTarget } from "./lib";

const out = process.argv[2] as string;
const stack = JSON.parse(
	(await import("node:fs")).readFileSync(join(out, "stack.json"), "utf8"),
);
copyProfile(join(out, "profile-base"), join(out, "profile-x"));
const app = launch({
	profile: join(out, "profile-x"),
	origin: stack.origin,
	port: 48450,
	home: join(out, "home"),
	modelUrl: stack.modelUrl,
});
const t = await pageTarget(48450, 60000);
const c = await Cdp.connect(t.webSocketDebuggerUrl);
await delay(6000);
console.log(
	await c.eval(
		`JSON.stringify({url: location.href, ph: [...document.querySelectorAll('textarea')].map(t=>t.placeholder), text: document.body.innerText.slice(0,500)})`,
	),
);
await c.send("Input.dispatchKeyEvent", {
	type: "rawKeyDown",
	key: "O",
	code: "KeyO",
	windowsVirtualKeyCode: 79,
	modifiers: 12,
});
await c.send("Input.dispatchKeyEvent", {
	type: "keyUp",
	key: "O",
	code: "KeyO",
	windowsVirtualKeyCode: 79,
	modifiers: 12,
});
await delay(3000);
console.log(
	await c.eval(
		`JSON.stringify({url: location.href, ph: [...document.querySelectorAll('textarea')].map(t=>t.placeholder), kinds:[...document.querySelectorAll('[data-kind]')].map(e=>e.dataset.kind), text: document.body.innerText.slice(0,500)})`,
	),
);
c.close();
await app.quit();
process.exit(0);
