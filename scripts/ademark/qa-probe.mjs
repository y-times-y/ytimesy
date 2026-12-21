// QA probe (throwaway): evaluate an expression in the hidden app's page over CDP (reads only).
const port = process.env.QA_PORT || "19460";
const expression = process.argv[2];
const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = list.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => {
	ws.onopen = r;
});
let id = 0;
const send = (m, p) =>
	new Promise((r) => {
		const i = ++id;
		const h = (e) => {
			const d = JSON.parse(e.data);
			if (d.id === i) {
				ws.removeEventListener("message", h);
				r(d.result || d);
			}
		};
		ws.addEventListener("message", h);
		ws.send(JSON.stringify({ id: i, method: m, params: p }));
	});
const r = await send("Runtime.evaluate", {
	expression,
	returnByValue: true,
	awaitPromise: true,
});
if (!r.result) {
	console.log("CDP error", JSON.stringify(r).slice(0, 300));
	process.exit(1);
}
console.log(
	r.exceptionDetails
		? "EXC " + JSON.stringify(r.exceptionDetails).slice(0, 300)
		: "",
	typeof r.result.value === "string"
		? r.result.value
		: JSON.stringify(r.result.value),
);
ws.close();
