// Proof of the browser helper against the real loopback bridge, in a hidden throwaway Electron instance.
//   HELPER=<ytimesy-browser-tools> ELECTRON=<Electron binary> APP=<proof app dir> WORK=<empty dir> node proof.mjs
// (SANDBOX_LOOPBACK_ONLY=1 runs the helper under a macOS sandbox profile that denies every non-loopback connection.)
// Checks the allow-list, the tools on a real page, the address policy, the take-down on bridge close, and
// that the helper holds no network connection except the loopback bridge (lsof sampled every 100 ms).
// Everything it starts is killed at the end. Page screenshots only (CDP), never the screen.
import { execSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const { HELPER, ELECTRON, APP, WORK } = process.env;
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
const bridgePort = new URL(bridge.wsUrl).port;
note("bridge up", true, bridge.httpUrl.replace(/\/[^/]+$/, "/<token>"));

const sandboxed = process.env.SANDBOX_LOOPBACK_ONLY === "1";
const profile =
	'(version 1)(allow default)(deny network*)(allow network* (remote ip "localhost:*"))(allow network* (local ip "localhost:*"))(allow network* (remote unix-socket))(allow network* (local unix-socket))';
const argv = sandboxed
	? ["/usr/bin/sandbox-exec", "-p", profile, HELPER, "mcp"]
	: [HELPER, "mcp"];
const mcp = spawn(argv[0], argv.slice(1), {
	env: { BU_CDP_WS: bridge.wsUrl, BH_HOME: path.join(WORK, "bh") },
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

// Sample the helper's network sockets for the whole run.
const sockets = new Set();
let sampling = true;
const sampler = (async () => {
	while (sampling) {
		try {
			const pids = execSync("pgrep -f ytimesy-browser-tools || true")
				.toString()
				.split("\n")
				.filter(Boolean);
			for (const pid of pids) {
				const out = execSync(
					`lsof -nP -a -p ${pid} -i 2>/dev/null || true`,
				).toString();
				for (const l of out.split("\n").slice(1))
					if (l.trim()) sockets.add(l.trim().split(/\s+/).slice(7).join(" "));
			}
		} catch {}
		await sleep(100);
	}
})();

const init = await rpc("initialize", {
	protocolVersion: "2025-03-26",
	capabilities: {},
	clientInfo: { name: "proof", version: "0" },
});
mcp.stdin.write(
	JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) +
		"\n",
);
note("mcp initialize", Boolean(init.result), init.result?.serverInfo?.name);
const list = await rpc("tools/list", {});
const names = list.result.tools.map((t) => t.name);
fs.writeFileSync(path.join(OUT, "tools.json"), JSON.stringify(names, null, 1));
note("tools/list", names.length === 14, names.join(","));

let r = await call("browser_goto", { url: `${bridge.base}/` });
note("browser_goto", !r.err, r.text);
r = await call("browser_wait_for_load");
note("browser_wait_for_load", !r.err, r.text);
r = await call("browser_page_info");
note("browser_page_info", !r.err && r.text.includes('"w"'), r.text);
r = await call("browser_goto", { url: "file:///etc/hosts" });
note("file:// refused by the address policy", r.err, r.text);
r = await call("browser_goto", {
	url: "http://169.254.169.254/latest/meta-data/",
});
note("metadata address refused", r.err, r.text);
r = await call("browser_fill", { selector: "#name", text: "Ada" });
note("browser_fill", !r.err, r.text);
r = await call("browser_js", {
	expression:
		"(() => { const b = document.getElementById('go').getBoundingClientRect(); return [Math.round(b.x + b.width/2), Math.round(b.y + b.height/2)]; })()",
});
const bxy = JSON.parse(
	(r.text.match(/\[\s*\d+\s*,\s*\d+\s*\]/) ?? ["[0,0]"])[0],
);
r = await call("browser_click", { x: bxy[0], y: bxy[1] });
note("browser_click", !r.err, r.text);
r = await call("browser_js", {
	expression:
		"document.getElementById('out').textContent + ' | ' + document.getElementById('typed').textContent",
});
note(
	"browser_js reads the result",
	!r.err && r.text.includes("Button clicked") && r.text.includes("Ada"),
	r.text,
);
r = await call("browser_type", { text: "!" });
note("browser_type", !r.err, r.text);
r = await call("browser_press", { key: "Enter" });
note("browser_press", !r.err, r.text);
r = await call("browser_scroll", { x: 200, y: 200, dy: 100 });
note("browser_scroll", !r.err, r.text);
r = await call("browser_dispatch_key", { selector: "#name", key: "Enter" });
note("browser_dispatch_key", !r.err, r.text);
r = await call("browser_wait_for_element", { selector: "#go", visible: true });
note("browser_wait_for_element", !r.err && r.text.includes("true"), r.text);
r = await call("browser_wait_for_network_idle", { timeout: 3 });
note("browser_wait_for_network_idle", !r.err, r.text);
r = await call("browser_wait", { seconds: 0.2 });
note("browser_wait", !r.err, r.text);
r = await call("browser_screenshot");
note(
	"browser_screenshot returns an image",
	!r.err && r.raw.result.content.some((c) => c.type === "image"),
	`${r.ms}ms`,
);
for (const gone of [
	"browser_cdp",
	"browser_http_get",
	"browser_new_tab",
	"browser_upload_file",
	"browser_start_remote",
	"browser_list_tabs",
	"browser_ensure_daemon",
	"browser_run_script",
]) {
	r = await call(gone);
	note(`${gone} does not exist`, r.err && /unknown tool/.test(r.text), r.text);
}

sampling = false;
await sampler;
const outside = [...sockets].filter(
	(s) =>
		!s.includes("127.0.0.1") &&
		!s.includes("[::1]") &&
		!s.includes("localhost"),
);
note(
	"every network socket seen on the helper is loopback",
	outside.length === 0,
	`${sockets.size} distinct: ${[...sockets].join(" ; ")}`,
);
note(
	"the only peer port is the bridge",
	[...sockets].every((s) => !s.includes("->") || s.includes(`:${bridgePort}`)),
	[...sockets].join(" ; "),
);

// The bridge closing (turn end) ends the helper by itself.
fs.writeFileSync(path.join(OUT, "quit"), "1");
const t0 = Date.now();
while (Date.now() - t0 < 15000 && mcp.exitCode === null) await sleep(100);
note(
	"the helper exits by itself once the bridge closes",
	mcp.exitCode !== null,
	`${Date.now() - t0}ms code=${mcp.exitCode}`,
);
await sleep(800);
const left = execSync("ps -axo pid,command")
	.toString()
	.split("\n")
	.filter(
		(l) =>
			(l.includes(`${path.basename(HELPER)} mcp`) || l.includes(ELECTRON)) &&
			!l.includes("zsh") &&
			!l.includes("grep"),
	);
note("no helper or app process left", left.length === 0, left.join(" / "));
for (const p of started) {
	try {
		p.kill("SIGKILL");
	} catch {}
}
fs.writeFileSync(path.join(OUT, "log.json"), JSON.stringify(log, null, 1));
fs.writeFileSync(path.join(OUT, "helper-stderr.txt"), stderr);
process.exit(log.some((l) => !l.ok) ? 1 : 0);
