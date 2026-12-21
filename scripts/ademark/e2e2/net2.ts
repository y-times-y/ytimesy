// Exploration: log the live-read/send calls (status and body) while a chat is opened from the sidebar:
//   tsx net2.ts <port> <chat title text> [reload]
import { setTimeout as delay } from "node:timers/promises";
import { attachPort } from "./drive";

const [port, title, reload] = process.argv.slice(2);
const c = await attachPort(Number(port));
await c.send("Network.enable");
const seen = new Map<string, string>();
c.on("Network.requestWillBeSent", (p) => {
	if (/local-live/.test(p.request.url))
		seen.set(
			p.requestId,
			`${p.request.method} ${p.request.url} ${p.request.postData ?? ""}`,
		);
});
c.on("Network.responseReceived", (p) => {
	if (seen.has(p.requestId))
		console.log("RESP", p.response.status, seen.get(p.requestId));
});
c.on("Network.loadingFinished", async (p) => {
	if (!seen.has(p.requestId)) return;
	const b = await c
		.send("Network.getResponseBody", { requestId: p.requestId })
		.catch(() => null);
	console.log("BODY", String(b?.body).slice(0, 1200));
});
if (reload) {
	await c.send("Page.navigate", { url: process.env.URL ?? "about:blank" });
	await delay(500);
	await c.send("Page.navigate", { url: process.env.URL ?? "about:blank" });
	await delay(6000);
}
if (!process.env.NOCLICK)
	console.log(
		await c.eval<string>(
			`(()=>{const a=[...document.querySelectorAll('button')].find(e=>(e.textContent||'').includes(${JSON.stringify(title)}) && e.closest('nav,aside,[data-sidebar]')); return a? (a.click(),'clicked'):'none'})()`,
		),
	);
await delay(12000);
console.log(
	"CONTENT",
	await c.eval<boolean>(
		"document.body.innerText.includes('hub-web first message')",
	),
);
process.exit(0);
