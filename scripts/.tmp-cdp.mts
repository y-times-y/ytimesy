// Tiny CDP driver for the dev desktop app: node scripts/.tmp-cdp.mts <cmd> [args]
import { writeFileSync } from "node:fs";
import WebSocket from "ws";
const targets = (await (await fetch("http://127.0.0.1:9333/json")).json()) as {
	type: string;
	webSocketDebuggerUrl: string;
}[];
const ws = new WebSocket(targets.find((t) => t.type === "page")!.webSocketDebuggerUrl);
await new Promise((r) => ws.once("open", r));
let id = 0;
const pending = new Map<number, (v: any) => void>();
ws.on("message", (m) => {
	const msg = JSON.parse(String(m));
	if (msg.id && pending.has(msg.id)) pending.get(msg.id)!(msg);
});
const send = (method: string, params: object = {}) =>
	new Promise<any>((resolve) => {
		const n = ++id;
		pending.set(n, resolve);
		ws.send(JSON.stringify({ id: n, method, params }));
	});
const [cmd, ...args] = process.argv.slice(2);
if (cmd === "shot") {
	const r = await send("Page.captureScreenshot", { format: "png" });
	writeFileSync(args[0]!, Buffer.from(r.result.data, "base64"));
} else if (cmd === "eval") {
	const r = await send("Runtime.evaluate", { expression: args[0], awaitPromise: true, returnByValue: true });
	console.log(JSON.stringify(r.result?.result?.value ?? r.result?.exceptionDetails ?? r.result).slice(0, 4000));
} else if (cmd === "type") {
	await send("Runtime.evaluate", { expression: "document.querySelector('textarea').focus()" });
	await send("Input.insertText", { text: args[0] });
} else if (cmd === "click") {
	// click the first visible element whose text matches
	const r = await send("Runtime.evaluate", {
		expression: `(() => { const t = ${JSON.stringify(args[0])}; const els = [...document.querySelectorAll('button,a,[role=button],[role=menuitem],[role=option],label')]; const el = els.find(e => (e.innerText||e.getAttribute('aria-label')||'').trim().toLowerCase().startsWith(t.toLowerCase()) && e.offsetParent !== null); if(!el) return 'not found'; el.click(); return 'clicked: '+(el.innerText||'').trim().slice(0,40); })()`,
		returnByValue: true,
	});
	console.log(r.result.result.value);
}
ws.close();
