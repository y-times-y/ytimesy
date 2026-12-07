// One CDP evaluation against the hidden app that e2e-real-app.ts started
// (own port only): prints the JSON result. Exploration helper.
//   node --import tsx scripts/ademark/e2e-real-eval.ts <port> '<expression>'
import { Cdp } from "./lib";

const port = Number(process.argv[2]);
if (port < 19400 || port > 19999) throw new Error("not one of our ports");
const list = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as {
	type: string;
	webSocketDebuggerUrl: string;
}[];
const page = list.find((t) => t.type === "page");
if (!page) throw new Error("no page");
const c = await Cdp.connect(page.webSocketDebuggerUrl);
const value = await c.eval(process.argv[3] ?? "location.href");
console.log(typeof value === "string" ? value : JSON.stringify(value, null, 1));
c.close();
process.exit(0);
