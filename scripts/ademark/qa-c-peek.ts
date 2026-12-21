// QA matrix C: look at the app's current page (text + screenshot).
//   node --import tsx scripts/ademark/qa-c-peek.ts [name] [--nav <path>] [--n 4000]
import { setTimeout as delay } from "node:timers/promises";
import { attach, shot, stack, text } from "./qa-c-lib";

const args = process.argv.slice(2);
const name =
	args.find((a) => !a.startsWith("--") && args.indexOf(a) === 0) ?? "peek";
const navAt = args.indexOf("--nav");
const nAt = args.indexOf("--n");
const c = await attach();
if (navAt >= 0) {
	await c.send("Page.navigate", { url: `${stack.origin}${args[navAt + 1]}` });
	await delay(5000);
}
const n = nAt >= 0 ? Number(args[nAt + 1]) : 3000;
console.log(await text(c, n));
console.log("shot:", await shot(c, name));
process.exit(0);
