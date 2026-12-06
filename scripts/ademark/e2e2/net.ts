// Exploration: reload a chat page in our Chrome and log the live-read calls: tsx net.ts <port> <url>
import { setTimeout as delay } from "node:timers/promises";
import { attachPort } from "./drive";

const [port, url] = process.argv.slice(2);
const c = await attachPort(Number(port));
await c.send("Network.enable");
const seen = new Map<string, string>();
c.on("Network.requestWillBeSent", (p) => {
	if (/local-live|device|_serverFn|api/.test(p.request.url))
		seen.set(
			p.requestId,
			`${p.request.method} ${p.request.url} ${p.request.postData ?? ""}`.slice(
				0,
				900,
			),
		);
});
c.on("Network.responseReceived", (p) => {
	if (seen.has(p.requestId))
		console.log("RESP", p.response.status, seen.get(p.requestId));
});
let shown = 0;
c.on("Network.loadingFinished", async (p) => {
	if (
		!seen.has(p.requestId) ||
		!seen.get(p.requestId)?.includes("_serverFn") ||
		shown > 30 ||
		!seen.get(p.requestId)?.includes("32d6f3fe")
	)
		return;
	const b = await c
		.send("Network.getResponseBody", { requestId: p.requestId })
		.catch(() => null);
	if (b) {
		shown++;
		console.log(
			"BODY",
			seen.get(p.requestId)?.slice(0, 90),
			"=>",
			String(b.body).slice(0, 2500),
		);
	}
});
await c.send("Runtime.enable");
c.on("Runtime.exceptionThrown", (p) =>
	console.log("EXC", JSON.stringify(p.exceptionDetails).slice(0, 400)),
);
c.on("Runtime.consoleAPICalled", (p) =>
	console.log(
		"CONSOLE",
		p.type,
		JSON.stringify(p.args.map((a: any) => a.value ?? a.description)).slice(
			0,
			300,
		),
	),
);
await c.send("Page.navigate", { url });
await delay(15000);
console.log(await c.eval<string>("document.body.innerText.slice(-600)"));
process.exit(0);
