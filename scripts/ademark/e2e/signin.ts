// Sign the app (or any CDP page) in with the stack's session cookie:
// `tsx signin.ts <cdp-port> <stack.json>`. Works for the packaged app and a browser.
import { readFileSync } from "node:fs";
import { Cdp } from "../lib";

const [portArg, stackFile] = process.argv.slice(2);
const stack = JSON.parse(readFileSync(stackFile as string, "utf8")) as {
	origin: string;
	cookie: string;
};
const list = (await (
	await fetch(`http://127.0.0.1:${portArg}/json`)
).json()) as { type: string; url: string; webSocketDebuggerUrl: string }[];
const t = list.find((x) => x.type === "page" && !x.url.startsWith("devtools"));
if (!t) throw new Error("no page");
const c = await Cdp.connect(t.webSocketDebuggerUrl);
await c.send("Network.enable");
await c.send("Network.setCookie", {
	name: "better-auth.session_token",
	value: stack.cookie,
	url: stack.origin,
	httpOnly: true,
	expires: Math.floor(Date.now() / 1000) + 86400,
});
await c.send("Page.navigate", { url: stack.origin });
console.log("cookie set, navigated");
c.close();
process.exit(0);
