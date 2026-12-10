// Throwaway hidden Electron main for scripts/browser-tools-proof: the real browser controller and service
// (not a stand-in) with the helper, driven by calls made here. Writes results to $PROOF_OUT/service.json.
//   node_modules/.bin/esbuild scripts/browser-tools-proof/service-app.ts --bundle --platform=node --format=cjs --external:electron --outfile=<dir>/main.cjs
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { app, BrowserWindow } from "electron";
import { createBrowserController } from "../../packages/desktop/src/browser/controller.ts";
import { browserToolsPath } from "../../packages/desktop/src/browser/tools.ts";

const OUT = process.env.PROOF_OUT as string;
const BIN = process.env.PROOF_HELPER as string;
const PAGE = `<!doctype html><title>Greeter</title><input id="name"><button id="submit" onclick="document.getElementById('result').textContent='Greeting for '+document.getElementById('name').value">Submit</button><p id="result">none</p>`;
app.dock?.hide();
app.whenReady().then(async () => {
	const pages = http.createServer((_q, r) => {
		r.setHeader("content-type", "text/html");
		r.end(PAGE);
	});
	await new Promise<void>((d) => pages.listen(0, "127.0.0.1", d));
	const base = `http://127.0.0.1:${(pages.address() as { port: number }).port}/`;
	new BrowserWindow({ show: false });
	const controller = createBrowserController({
		appOrigin: "http://127.0.0.1:1",
		push: () => undefined,
		toolsBinary: () =>
			browserToolsPath({
				platform: "darwin",
				resourcesPath: undefined,
				packaged: false,
				sourceDir: path.dirname(BIN),
				exists: () => true,
			})
				? BIN
				: null,
	});
	const s = controller.service;
	const log: unknown[] = [];
	const t0 = Date.now();
	const call = async (chat: string, turn: string, c: unknown) => {
		const start = Date.now();
		const a = await s.call(chat, turn, c as never);
		log.push({
			chat,
			ms: Date.now() - start,
			c: JSON.stringify(c).slice(0, 80),
			a: JSON.stringify(a).slice(0, 200),
		});
		fs.writeFileSync(
			path.join(OUT, "service.json"),
			JSON.stringify({ base, log }, null, 1),
		);
	};
	s.beginTurn("A", "1");
	await call("A", "1", { action: "open", url: base });
	await call("A", "1", {
		action: "tool",
		tool: "browser_fill",
		args: { selector: "#name", text: "Ada" },
	});
	await call("A", "1", {
		action: "tool",
		tool: "browser_js",
		args: {
			expression:
				"(() => { const r = document.getElementById('submit').getBoundingClientRect(); return { x: Math.round(r.x + r.width/2), y: Math.round(r.y + r.height/2) }; })()",
		},
	});
	await call("A", "1", {
		action: "tool",
		tool: "browser_js",
		args: { expression: "document.getElementById('result').textContent" },
	});
	await call("A", "1", { action: "screenshot" });
	fs.writeFileSync(path.join(OUT, "done"), String(Date.now() - t0));
	app.quit();
});
