// "workspace host v1.1" against the local Docker daemon: a PTY, the HTTP proxy
// (container address and loopback relay) and the desktop's viewer port.
// Skipped unless WORKSPACE_HOST_INTEGRATION=1. Builds ytimesy-workspace:base
// on first run (kept afterwards); the desktop script is the app's
// START_WORKSPACE_DESKTOP, loaded through tsx, so it runs unchanged.
// Run: WORKSPACE_HOST_INTEGRATION=1 node --test infra/workspace-host/interactive.integration.test.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { once } from "node:events";
import { request as httpRequest } from "node:http";
import { dirname, resolve } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { runnerSignedMaterial } from "../claude-runner-box/server.mjs";
import { createWorkspaceHostServer } from "./server.mjs";
import { webSocketConnection } from "./websocket.mjs";
import { createWorkspaces, detectRuntime, dockerCli, ensureBaseImage } from "./workspaces.mjs";

const enabled = process.env.WORKSPACE_HOST_INTEGRATION === "1";
const here = dirname(fileURLToPath(import.meta.url));
const ID = `itest-pty-${randomBytes(4).toString("hex")}`;
const VIEWER_CREDENTIAL = `ytimesy:${randomBytes(12).toString("hex")}`;

const DESKTOP_EXPORTS = `Promise.all([import("./src/server/adapters/freestyle/start-desktop.ts"), import("./src/server/adapters/freestyle/desktop-wallpaper.ts")]).then(([m, w]) => process.stdout.write(JSON.stringify({
	setup: m.DESKTOP_CREDENTIAL_DROP_SETUP, ready: m.DESKTOP_PRIVATE_READY, start: m.START_WORKSPACE_DESKTOP,
	credentialPath: m.DESKTOP_VIEWER_CREDENTIAL_PATH, vncPasswordPath: m.DESKTOP_VNC_PASSWORD_PATH,
	wallpaperPath: w.DESKTOP_WALLPAPER_B64_PATH, wallpaper: w.desktopWallpaperBase64() })))`;

/** The desktop's shell scripts and paths, exactly as the edge sends them. */
const desktopScripts = () =>
	JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "-e", DESKTOP_EXPORTS], { cwd: resolve(here, "../.."), encoding: "utf8" }));

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

async function eventually(attempt, { tries = 60, pauseMs = 500 } = {}) {
	let last;
	for (let at = 0; at < tries; at++) {
		try {
			return await attempt();
		} catch (error) {
			last = error;
			await pause(pauseMs);
		}
	}
	throw last;
}

describe("workspace host v1.1 against local Docker", { skip: !enabled && "set WORKSPACE_HOST_INTEGRATION=1" }, () => {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	let server;
	let port;

	const signed = (method, target, body = "") => {
		const expires = String(Date.now() + 300_000);
		const nonce = randomBytes(16).toString("hex");
		const material = Buffer.from(runnerSignedMaterial(method, target, expires, nonce, body));
		return {
			"x-ytimesy-delivery-expires": expires,
			"x-ytimesy-runner-nonce": nonce,
			"x-ytimesy-runner-signature-ed25519": sign(null, material, privateKey).toString("base64url"),
		};
	};
	const call = async (method, target, input) => {
		const body = input === undefined ? "" : JSON.stringify(input);
		const response = await fetch(`http://127.0.0.1:${port}${target}`, {
			method,
			body: method === "GET" ? undefined : body,
			headers: { "content-type": "application/json", ...signed(method, target, body) },
		});
		return { status: response.status, json: await response.json() };
	};
	const exec = (command, timeoutMs = 60_000) => call("POST", `/v1/workspaces/${ID}/exec`, { command, timeoutMs });
	const proxied = (path, headers = {}) => {
		const target = `/v1/workspaces/${ID}/http${path}`;
		return fetch(`http://127.0.0.1:${port}${target}`, { headers: { ...headers, ...signed("GET", target) } });
	};
	const upgrade = (target, headers = {}) =>
		new Promise((done, fail) => {
			const outgoing = httpRequest({
				host: "127.0.0.1",
				port,
				path: target,
				agent: false,
				headers: {
					connection: "Upgrade",
					upgrade: "websocket",
					"sec-websocket-version": "13",
					"sec-websocket-key": randomBytes(16).toString("base64"),
					...headers,
					...signed("GET", target),
				},
			});
			outgoing.on("upgrade", (_response, socket, head) => done(webSocketConnection(socket, { role: "client", head })));
			outgoing.on("response", (response) => fail(new Error(`upgrade answered ${response.statusCode}`)));
			outgoing.on("error", fail);
			outgoing.end();
		});

	before(async () => {
		const runtime = await detectRuntime(dockerCli);
		await ensureBaseImage(dockerCli, { directory: here });
		server = createWorkspaceHostServer({
			publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
			workspaces: createWorkspaces({ runtime, capacity: 3 }),
		});
		server.listen(0, "127.0.0.1");
		await once(server, "listening");
		port = server.address().port;
		const created = await call("POST", "/v1/workspaces", { id: ID, cpu: 2, memoryMiB: 2048, diskMiB: 10240 });
		assert.equal(created.status, 201, JSON.stringify(created.json));
	});

	after(async () => {
		if (port) await call("DELETE", `/v1/workspaces/${ID}`);
		server?.closeAllConnections?.();
		server?.close();
	});

	it("opens a PTY that runs echo hi, resizes and reports its exit", async () => {
		const pty = await upgrade(`/v1/workspaces/${ID}/pty?cols=80&rows=24`);
		let output = "";
		const exited = new Promise((done) =>
			pty.on("message", (data, binary) => {
				if (binary) output += data.toString("utf8");
				else done(JSON.parse(data.toString()));
			}),
		);
		// The quotes keep the echoed input line from passing for the command's output;
		// bash's bracketed-paste switch (ESC[?2004l) comes before it, ending in \r.
		pty.send(Buffer.from("echo h''i; tty; whoami\r"), true);
		await eventually(() => assert.match(output, /\rhi\r\n\/dev\/pts\/\d+\r\nagent\r\n/), { tries: 40, pauseMs: 250 });
		pty.send(JSON.stringify({ type: "resize", cols: 132, rows: 43 }));
		await eventually(
			async () => {
				pty.send(Buffer.from("stty size\r"), true);
				await pause(300);
				assert.match(output, /\r43 132\r\n/);
			},
			{ tries: 10, pauseMs: 200 },
		);
		pty.send(Buffer.from("exit 3\r"), true);
		assert.deepEqual(await exited, { type: "exit", code: 3 });
	});

	it("hangs the PTY's processes up when the socket closes", async () => {
		const pty = await upgrade(`/v1/workspaces/${ID}/pty?command=${encodeURIComponent("exec sleep 4321")}`);
		// [s]leep: the pattern must not match the pgrep command line itself.
		const sleeping = async () => (await exec("pgrep -f '[s]leep 4321' || true")).json.stdout;
		await eventually(async () => assert.match(await sleeping(), /\d/), { tries: 20, pauseMs: 250 });
		pty.close(1000);
		await eventually(async () => assert.equal(await sleeping(), ""), { tries: 20, pauseMs: 250 });
	});

	it("proxies HTTP to python3 -m http.server 8000 on the container's address", async () => {
		await exec(
			"mkdir -p /tmp/site/sub && echo hello-from-8000 > /tmp/site/sub/index.html && cd /tmp/site && (setsid nohup python3 -m http.server 8000 >/tmp/http-8000.log 2>&1 < /dev/null &)",
		);
		const response = await eventually(async () => {
			const answer = await proxied("/8000/sub/");
			assert.equal(answer.status, 200);
			return answer;
		});
		assert.equal(await response.text(), "hello-from-8000\n");
		assert.equal((await proxied("/8000/missing.txt")).status, 404);
	});

	it("proxies HTTP to a server on the container's loopback through the relay", async () => {
		await exec("cd /tmp/site && (setsid nohup python3 -m http.server 8001 --bind 127.0.0.1 >/tmp/http-8001.log 2>&1 < /dev/null &)");
		const response = await eventually(async () => {
			const answer = await proxied("/8001/sub/index.html");
			assert.equal(answer.status, 200);
			return answer;
		});
		assert.equal(await response.text(), "hello-from-8000\n");
	});

	it("starts the desktop script unchanged and reaches its viewer port through the proxy", { timeout: 360_000 }, async () => {
		const scripts = desktopScripts();
		const setup = await exec(scripts.setup, 15_000);
		assert.ok(setup.json.stdout.includes(scripts.ready), JSON.stringify(setup.json));
		// What ensureDesktopProcesses writes before the start script.
		for (const [path, contents] of [
			[scripts.wallpaperPath, scripts.wallpaper],
			[scripts.credentialPath, VIEWER_CREDENTIAL],
			[scripts.vncPasswordPath, "abcd1234"],
		]) {
			const written = await call("POST", `/v1/workspaces/${ID}/write`, { path, base64: Buffer.from(contents).toString("base64") });
			assert.equal(written.status, 200, JSON.stringify(written.json));
		}
		const started = await exec(scripts.start, 300_000);
		assert.equal(started.json.exitCode, 0, `${started.json.stdout}\n${started.json.stderr}`);
		// websockify has no web root: a plain GET is answered 405; its credential check is on the upgrade.
		await eventually(async () => assert.equal((await proxied("/6080/")).status, 405, "the viewer port answers"));
		await assert.rejects(
			upgrade(`/v1/workspaces/${ID}/http/6080/websockify`, { "sec-websocket-protocol": "binary" }),
			/upgrade answered 401/,
		);
		const authorization = `Basic ${Buffer.from(VIEWER_CREDENTIAL).toString("base64")}`;
		const viewer = await eventually(() => upgrade(`/v1/workspaces/${ID}/http/6080/websockify`, { authorization, "sec-websocket-protocol": "binary" }), {
			tries: 20,
		});
		const [greeting] = await once(viewer, "message");
		assert.match(greeting.toString("latin1"), /^RFB 003\.00\d\n$/);
		viewer.close(1000);
	});
});
