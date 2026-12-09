// Throwaway proof app for scripts/browser-harness-spike/proof.mjs: a hidden window holding one WebContentsView
// (the built-in browser's web preferences) and the DevTools bridge on it. Build (from the repo root):
//   node_modules/.bin/esbuild scripts/browser-harness-spike/proof-app.ts --bundle --platform=node --format=cjs --external:electron --outfile=<dir>/main.cjs
// and put {"main":"main.cjs"} in <dir>/package.json. Writes the bridge URL to $PROOF_OUT/bridge.json.

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { app, BrowserWindow, session, WebContentsView } from "electron";
import { startCdpBridge } from "../../packages/desktop/src/browser/cdp-bridge.ts";
import {
	browserWebPreferences,
	requestVerdict,
} from "../../packages/desktop/src/browser/security.ts";
import { browserUrlVerdict } from "../../src/domain/browser-url-policy.ts";

const OUT = process.env.PROOF_OUT as string;
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Proof page</title></head>
<body style="font:18px sans-serif;padding:24px"><h1>Hello from the proof page</h1>
<form onsubmit="return false"><label for="name">Your name</label> <input id="name" autocomplete="off"></form>
<p><button id="go" type="button" style="padding:10px 20px">Reveal</button></p>
<p id="typed">typed: (nothing)</p><p id="out">not clicked</p>
<script>
document.getElementById('name').addEventListener('input', e => { document.getElementById('typed').textContent = 'typed: ' + e.target.value; });
document.getElementById('go').addEventListener('click', () => { document.getElementById('out').textContent = 'Button clicked'; });
</script></body></html>`;

app.dock?.hide();
app.whenReady().then(async () => {
	const pages = http.createServer((_q, r) => {
		r.setHeader("content-type", "text/html");
		r.end(PAGE);
	});
	await new Promise<void>((d) => pages.listen(0, "127.0.0.1", d));
	const base = `http://127.0.0.1:${(pages.address() as { port: number }).port}`;

	const ses = session.fromPartition("persist:ytimesy-browser-proof");
	ses.webRequest.onBeforeRequest((details, cb) => {
		cb({
			cancel:
				requestVerdict({
					url: details.url,
					pageUrl: details.webContents?.getURL() ?? "",
					approved: new Set(),
					isMainFrame: details.resourceType === "mainFrame",
				}) === "cancel",
		});
	});
	const win = new BrowserWindow({
		show: false,
		width: 1100,
		height: 760,
		webPreferences: { sandbox: true, contextIsolation: true },
	});
	const view = new WebContentsView({
		webPreferences: {
			...browserWebPreferences(),
			partition: "persist:ytimesy-browser-proof",
		},
	});
	win.contentView.addChildView(view);
	view.setBounds({ x: 0, y: 0, width: 1100, height: 760 });
	const contents = view.webContents;
	contents.debugger.attach("1.3");
	await contents.loadURL("about:blank");

	const bridge = await startCdpBridge({
		debugger: contents.debugger as never,
		page: { url: () => contents.getURL(), title: () => contents.getTitle() },
		checkAddress: async (raw) => {
			const v = browserUrlVerdict(raw, new Set());
			return v.verdict === "block"
				? { ok: false, error: v.reason }
				: { ok: true, url: v.url };
		},
		browserVersion: {
			product: `Chrome/${process.versions.chrome}`,
			userAgent: contents.getUserAgent(),
		},
	});
	fs.writeFileSync(
		path.join(OUT, "bridge.json"),
		JSON.stringify({ wsUrl: bridge.wsUrl, httpUrl: bridge.httpUrl, base }),
	);
	// Quit when the driver drops a file (so the proof closes it cleanly).
	const t = setInterval(async () => {
		if (fs.existsSync(path.join(OUT, "quit"))) {
			clearInterval(t);
			await bridge.close();
			app.quit();
		}
	}, 200);
});
