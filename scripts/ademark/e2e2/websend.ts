// Exploration: send a message from the web composer and time when the answer shows without a reload:
//   tsx websend.ts <chrome port> <text>
import { setTimeout as delay } from "node:timers/promises";
import { attachPort, sendText } from "./drive";

const [port, text] = process.argv.slice(2);
const c = await attachPort(Number(port));
const count = () =>
	c.eval<number>(
		"document.body.innerText.split('Hello there, friend.').length - 1",
	);
const before = await count();
const t0 = Date.now();
console.log(
	"sent",
	await sendText(c, text as string),
	"answers before",
	before,
);
for (let i = 0; i < 120; i++) {
	const n = await count();
	if (n > before) {
		console.log("answer shown after ms", Date.now() - t0);
		break;
	}
	await delay(1000);
}
console.log("answers now", await count());
process.exit(0);
