// Spike proof: the real harness MCP server drives ONE built-in-browser-style view through the
// loopback bridge, in a hidden throwaway Electron instance. Usage:
//   UIH=<harness binary> ELECTRON=<Electron binary> APP=<proof app dir> WORK=<empty dir> node proof.mjs
// Everything it starts is killed at the end. Page screenshots only (CDP), never the screen.
import { execSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import WebSocket from "ws";

const { UIH, ELECTRON, APP, WORK } = process.env;
const OUT = path.join(WORK, "out");
fs.mkdirSync(OUT, { recursive: true });
const log = [];
const note = (name, ok, detail = "") => {
	log.push({ name, ok, detail: String(detail).slice(0, 300) });
	console.log(
		`${ok ? "PASS" : "FAIL"} ${name} ${String(detail).slice(0, 200)}`,
	);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const started = [];

const electron = spawn(
	ELECTRON,
	[
		APP,
		`--user-data-dir=${path.join(WORK, "profile")}`,
		"--remote-debugging-port=9666",
		"--use-mock-keychain",
	],
	{
		env: { ...process.env, PROOF_OUT: OUT, YTIMESY_DEV_HIDE_WINDOW: "1" },
		stdio: "ignore",
	},
);
started.push(electron);
for (let i = 0; i < 100 && !fs.existsSync(path.join(OUT, "bridge.json")); i++)
	await sleep(200);
const bridge = JSON.parse(
	fs.readFileSync(path.join(OUT, "bridge.json"), "utf8"),
);
note("bridge up", true, bridge.httpUrl.replace(/\/[^/]+$/, "/<token>"));

const bhEnv = {
	PATH: process.env.PATH,
	HOME: process.env.HOME,
	BU_CDP_WS: bridge.wsUrl,
	BH_HOME: path.join(WORK, "bh-home"),
	BH_TAB_MARKER: "0",
	UI_HARNESS_TELEMETRY: "0",
	BH_TELEMETRY: "0",
	BROWSER_USE_OFFLINE: "1",
};
const mcp = spawn(UIH, ["mcp"], {
	env: bhEnv,
	stdio: ["pipe", "pipe", "pipe"],
});
started.push(mcp);
let stderr = "";
mcp.stderr.on("data", (d) => (stderr += d));
let buf = "";
const pending = new Map();
mcp.stdout.on("data", (d) => {
	buf += d;
	for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
		const line = buf.slice(0, i);
		buf = buf.slice(i + 1);
		if (!line.trim()) continue;
		const msg = JSON.parse(line);
		if (msg.id && pending.has(msg.id)) pending.get(msg.id)(msg);
	}
});
let nid = 0;
const rpc = (method, params) =>
	new Promise((resolve, reject) => {
		const id = ++nid;
		const t = setTimeout(() => reject(new Error(`timeout ${method}`)), 60000);
		pending.set(id, (m) => {
			clearTimeout(t);
			resolve(m);
		});
		mcp.stdin.write(
			JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n",
		);
	});
const call = async (name, args = {}) => {
	const t0 = Date.now();
	const m = await rpc("tools/call", { name, arguments: args });
	const text = (m.result?.content ?? [])
		.map((c) => (c.type === "text" ? c.text : `[${c.type}]`))
		.join(" ");
	return {
		err: Boolean(m.error || m.result?.isError),
		text: m.error ? JSON.stringify(m.error) : text,
		ms: Date.now() - t0,
		raw: m,
	};
};

const init = await rpc("initialize", {
	protocolVersion: "2025-03-26",
	capabilities: {},
	clientInfo: { name: "spike", version: "0" },
});
mcp.stdin.write(
	JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) +
		"\n",
);
note("mcp initialize", Boolean(init.result), init.result?.serverInfo?.name);
const list = await rpc("tools/list", {});
const names = list.result.tools.map((t) => t.name);
fs.writeFileSync(path.join(OUT, "tools.json"), JSON.stringify(names, null, 1));
note("tools/list", names.length > 0, `${names.length} tools`);

let r = await call("browser_page_info");
note("browser_page_info", !r.err, `${r.ms}ms ${r.text}`);
r = await call("browser_goto", { url: `${bridge.base}/` });
note("browser_goto local page", !r.err, `${r.ms}ms ${r.text}`);
r = await call("browser_wait_for_load");
note("browser_wait_for_load", !r.err, r.text);
r = await call("browser_page_info");
note("page_info after goto", !r.err && r.text.includes("Proof page"), r.text);
r = await call("browser_goto", { url: "file:///etc/hosts" });
note("browser_goto file:// is refused by the address policy", r.err, r.text);
r = await call("browser_goto", {
	url: "http://169.254.169.254/latest/meta-data/",
});
note("browser_goto metadata address is refused", r.err, r.text);
r = await call("browser_js", { expression: "document.hasFocus()" });
note(
	"page has focus (the bridge sets focus emulation on attach)",
	!r.err && r.text === "true",
	r.text,
);
// click the input (find its centre in script), type, click button
r = await call("browser_js", {
	expression:
		"(() => { const b = document.getElementById('name').getBoundingClientRect(); return [Math.round(b.x + b.width/2), Math.round(b.y + b.height/2)]; })()",
});
note("browser_js geometry", !r.err, r.text);
const xy = JSON.parse(
	(r.text.match(/\[\s*\d+\s*,\s*\d+\s*\]/) ?? ["[0,0]"])[0],
);
r = await call("browser_click", { x: xy[0], y: xy[1] });
note("browser_click input", !r.err, r.text);
r = await call("browser_type", { text: "Ada Lovelace" });
note("browser_type", !r.err, r.text);
r = await call("browser_fill", { selector: "#name", text: "Grace Hopper" });
note("browser_fill", !r.err, r.text);
r = await call("browser_js", {
	expression:
		"(() => { const b = document.getElementById('go').getBoundingClientRect(); return [Math.round(b.x + b.width/2), Math.round(b.y + b.height/2)]; })()",
});
const bxy = JSON.parse(
	(r.text.match(/\[\s*\d+\s*,\s*\d+\s*\]/) ?? ["[0,0]"])[0],
);
r = await call("browser_click", { x: bxy[0], y: bxy[1] });
note("browser_click button", !r.err, r.text);
r = await call("browser_js", {
	expression:
		"document.getElementById('out').textContent + ' | ' + document.getElementById('typed').textContent + ' | ' + document.getElementById('name').value",
});
note(
	"browser_js reads result",
	!r.err &&
		r.text.includes("Button clicked") &&
		r.text.includes("Grace Hopper"),
	r.text,
);
r = await call("browser_press", { key: "Enter" });
note("browser_press", !r.err, r.text);
r = await call("browser_scroll", { x: 200, y: 200, dy: 100 });
note("browser_scroll", !r.err, r.text);
r = await call("browser_screenshot", { path: path.join(OUT, "shot.png") });
const shot = fs.existsSync(path.join(OUT, "shot.png"))
	? fs.statSync(path.join(OUT, "shot.png")).size
	: 0;
note(
	"browser_screenshot",
	!r.err && shot > 1000,
	`${r.ms}ms file=${shot}B ${r.text.slice(0, 120)}`,
);
for (const [name, args] of [
	["browser_list_tabs", {}],
	["browser_current_tab", {}],
	["browser_wait_for_element", { selector: "#go", visible: true }],
	["browser_wait_for_network_idle", { timeout: 3 }],
	[
		"browser_cdp",
		{ method: "Runtime.evaluate", params: { expression: "1+1" } },
	],
	["browser_cdp", { method: "Network.getAllCookies" }],
	["browser_cdp", { method: "Fetch.enable" }],
	[
		"browser_cdp",
		{ method: "Page.navigate", params: { url: "file:///etc/hosts" } },
	],
	[
		"browser_cdp",
		{ method: "Target.createTarget", params: { url: "about:blank" } },
	],
	["browser_new_tab", { url: "about:blank" }],
	["browser_upload_file", { selector: "input", path: "/etc/hosts" }],
	["browser_dispatch_key", { selector: "#name", key: "a" }],
	["browser_name_tab", { name: "x" }],
	["browser_close_tab", {}],
	["browser_http_get", { url: `${bridge.base}/` }],
	["browser_list_connections", {}],
	["browser_daemon_alive", {}],
]) {
	r = await call(name, args);
	note(
		`${name} ${JSON.stringify(args).slice(0, 70)}`,
		!r.err,
		`${r.ms}ms ${r.text.slice(0, 160)}`,
	);
}

// A second connection while the daemon holds the one slot must be refused.
const second = await new Promise((resolve) => {
	const ws = new WebSocket(bridge.wsUrl);
	ws.on("open", () => {
		ws.close();
		resolve("OPEN (bad)");
	});
	ws.on("unexpected-response", (_q, res) => resolve(`HTTP ${res.statusCode}`));
	ws.on("error", () => {});
});
note(
	"second connection refused",
	String(second).startsWith("HTTP 409"),
	second,
);
// A page-style connection (Origin header) is refused, even with the token.
const withOrigin = await new Promise((resolve) => {
	const ws = new WebSocket(bridge.wsUrl, {
		headers: { origin: "http://evil.example" },
	});
	ws.on("open", () => {
		ws.close();
		resolve("OPEN (bad)");
	});
	ws.on("unexpected-response", (_q, res) => resolve(`HTTP ${res.statusCode}`));
	ws.on("error", () => {});
});
note(
	"Origin header refused",
	String(withOrigin).startsWith("HTTP 403"),
	withOrigin,
);

// Cleanup: end the MCP server, then check no daemon is left.
const psBefore = execSync("ps -axo pid,command")
	.toString()
	.split("\n")
	.filter((l) => l.trim().split(/\s+/).slice(1).join(" ").startsWith(UIH));
if (!process.env.NO_RESTART) {
	r = await call("browser_restart_daemon", {});
	note("browser_restart_daemon", !r.err, r.text.slice(0, 160));
}
mcp.stdin.end();
await sleep(1500);
if (mcp.exitCode === null) mcp.kill("SIGTERM");
await sleep(1500);
const ps = execSync("ps -axo pid,command")
	.toString()
	.split("\n")
	.filter((l) => l.trim().split(/\s+/).slice(1).join(" ").startsWith(UIH));
note(
	"after the MCP server ended: the detached daemon is still running (expected; it holds the one bridge slot)",
	true,
	`before: ${psBefore.length} lines; after: ${ps.map((l) => l.trim()).join(" / ")}`,
);

// The bridge closing (turn end) drops the daemon's websocket; the daemon should then exit by itself.
fs.writeFileSync(path.join(OUT, "quit"), "1");
const t0 = Date.now();
let daemonGone = false;
while (Date.now() - t0 < 15000) {
	const alive = execSync("ps -axo pid,command")
		.toString()
		.split("\n")
		.filter((l) => l.trim().split(/\s+/).slice(1).join(" ").startsWith(UIH));
	if (alive.length === 0) {
		daemonGone = true;
		break;
	}
	await sleep(250);
}
note(
	"daemon exits by itself once the bridge closes",
	daemonGone,
	`${Date.now() - t0}ms`,
);
if (!daemonGone)
	for (const l of ps) {
		try {
			process.kill(Number(l.trim().split(/\s+/)[0]), "SIGTERM");
		} catch {}
	}
await sleep(1500);
const left = execSync("ps -axo pid,command")
	.toString()
	.split("\n")
	.filter((l) => l.includes(APP) && !l.includes("zsh"));
note("throwaway app exited", left.length === 0, left.join(" / "));
for (const p of started) {
	try {
		p.kill("SIGKILL");
	} catch {}
}
fs.writeFileSync(path.join(OUT, "log.json"), JSON.stringify(log, null, 1));
fs.writeFileSync(path.join(OUT, "mcp-stderr.txt"), stderr);
process.exit(0);
