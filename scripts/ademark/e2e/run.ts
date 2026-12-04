// Tiny CDP evaluator for hand-driven end-to-end checks of a desktop app this
// session started on its own debug port: `tsx run.ts <port> '<js expression>'`
// or `tsx run.ts <port> --shot` (CDP page screenshot, SHOT=<file>).
// Refuses a port whose listener is not our app (command must contain ytimesy
// or Electron).
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { Cdp } from "../lib";

const [portArg, ...rest] = process.argv.slice(2);
const port = Number(portArg);
const pid = execFileSync(
	"lsof",
	["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"],
	{ encoding: "utf8" },
)
	.split("\n")[0]
	?.trim();
const command = execFileSync("ps", ["-o", "command=", "-p", String(pid)], {
	encoding: "utf8",
});
if (!/ytimesy|Electron|Google Chrome/.test(command))
	throw new Error("not our app");
const list = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as {
	type: string;
	url: string;
	webSocketDebuggerUrl: string;
}[];
const pages = list.filter(
	(x) => x.type === "page" && !x.url.startsWith("devtools"),
);
const t =
	pages.find((x) =>
		x.url.startsWith(process.env.APP_ORIGIN ?? "http://127.0.0.1:8"),
	) ?? pages[0];
if (!t) throw new Error(`no page: ${JSON.stringify(list.map((x) => x.url))}`);
const c = await Cdp.connect(t.webSocketDebuggerUrl);
const expr = rest.join(" ");
if (expr === "--shot") {
	const { data } = await c.send<{ data: string }>("Page.captureScreenshot", {
		format: "png",
	});
	writeFileSync(
		process.env.SHOT ?? "/tmp/shot.png",
		Buffer.from(data, "base64"),
	);
	console.log("saved");
} else if (expr.startsWith("--press ")) {
	// --press key,code,vk,modifiers (modifiers: alt 1, ctrl 2, meta 4, shift 8)
	const [key, code, vk, modifiers] = expr.slice(8).split(",");
	for (const type of ["rawKeyDown", "keyUp"])
		await c.send("Input.dispatchKeyEvent", {
			type,
			key,
			code,
			windowsVirtualKeyCode: Number(vk),
			modifiers: Number(modifiers ?? 0),
		});
	console.log("pressed");
} else if (expr.startsWith("--type ")) {
	await c.send("Input.insertText", { text: expr.slice(7) });
	console.log("typed");
} else {
	const v = await c.eval(expr);
	console.log(typeof v === "string" ? v : JSON.stringify(v, null, 1));
}
c.close();
process.exit(0);
