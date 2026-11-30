// Unit tests for "workspace host v1.1": the PTY WebSocket, the HTTP proxy and
// their docker command lines (docker and the container mocked).
// Run: node --test infra/workspace-host/interactive.test.mjs
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { createServer, request as httpRequest } from "node:http";
import { connect } from "node:net";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import { createWorkspaceHostServer, parseInteractiveRoute, proxyRequestHeaders } from "./server.mjs";
import { signedHeaders } from "./server.test.mjs";
import { acceptWebSocket, webSocketConnection } from "./websocket.mjs";
import {
	PTY_DEFAULT_COMMAND,
	containerAddress,
	containerAddressArgs,
	createWorkspaces,
	isProxyPort,
	parsePtyRequest,
	portRelayArgs,
	ptyArgs,
	ptyHangupArgs,
	ptyResizeArgs,
} from "./workspaces.mjs";

const ID = "abcd1234";
const keyPair = () => {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	return { publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"), privateKey };
};
const edge = keyPair();
const WS_HEADERS = {
	connection: "Upgrade",
	upgrade: "websocket",
	"sec-websocket-version": "13",
	"sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
};

describe("v1.1 validation and docker command lines", () => {
	it("allows proxy ports 80, 443 and 1024-65535 only", () => {
		for (const port of [80, 443, 1024, 3000, 6080, 8000, 65_535]) assert.equal(isProxyPort(port), true, String(port));
		for (const port of [0, 22, 79, 81, 442, 444, 1023, 65_536, 8000.5, Number.NaN]) assert.equal(isProxyPort(port), false, String(port));
	});

	it("routes /pty and /http/:port/<path>, keeping the path and query", () => {
		assert.deepEqual(parseInteractiveRoute(`/v1/workspaces/${ID}/pty?cols=80&rows=24`), { kind: "pty", id: ID });
		assert.deepEqual(parseInteractiveRoute(`/v1/workspaces/${ID}/http/8000/assets/app.js?v=1`), {
			kind: "http",
			id: ID,
			port: 8000,
			path: "/assets/app.js?v=1",
		});
		assert.deepEqual(parseInteractiveRoute(`/v1/workspaces/${ID}/http/8000`), { kind: "http", id: ID, port: 8000, path: "/" });
		assert.deepEqual(parseInteractiveRoute(`/v1/workspaces/${ID}/http/8000?x=1`), { kind: "http", id: ID, port: 8000, path: "/?x=1" });
		assert.equal(parseInteractiveRoute(`/v1/workspaces/${ID}/exec`), null);
		assert.throws(() => parseInteractiveRoute(`/v1/workspaces/${ID}/http/22/`), /port/);
		assert.throws(() => parseInteractiveRoute(`/v1/workspaces/${ID}/http/abc/`), /port/);
		assert.throws(() => parseInteractiveRoute("/v1/workspaces/BAD/pty"), /id/);
	});

	it("parses the PTY's size, directory and command", () => {
		const parsed = parsePtyRequest(new URLSearchParams("cols=120&rows=40&cwd=/home/agent/repo&command=echo%20hi"));
		assert.deepEqual({ ...parsed, session: undefined }, { cols: 120, rows: 40, cwd: "/home/agent/repo", command: "echo hi", session: undefined });
		assert.match(parsed.session, /^[0-9a-f]{32}$/);
		const defaults = parsePtyRequest(new URLSearchParams(""));
		assert.deepEqual([defaults.cols, defaults.rows, defaults.cwd, defaults.command], [80, 24, "/workspace", PTY_DEFAULT_COMMAND]);
		assert.throws(() => parsePtyRequest(new URLSearchParams("cols=0")), /cols/);
		assert.throws(() => parsePtyRequest(new URLSearchParams("rows=9999")), /rows/);
		assert.throws(() => parsePtyRequest(new URLSearchParams("cwd=/etc")), /cwd/);
		assert.throws(() => parsePtyRequest(new URLSearchParams("command=%00")), /command/);
	});

	it("runs the PTY under script(1) in the container, user input only as arguments", () => {
		const args = ptyArgs(ID, { session: "f".repeat(32), cols: 100, rows: 30, cwd: "/workspace", command: "echo 'hi'; rm -rf /" });
		assert.deepEqual(args.slice(0, 8), ["exec", "--interactive", "--user", "agent", "--workdir", "/workspace", "--env", "TERM=xterm-256color"]);
		assert.equal(args[8], "ytimesy-ws-abcd1234");
		assert.deepEqual(args.slice(9, 11), ["bash", "-c"]);
		assert.match(args[11], /exec script -qefc "\$6" \/dev\/null/);
		assert.doesNotMatch(args[11], /rm -rf/);
		assert.deepEqual(args.slice(12, 18), ["workspace-pty", `/tmp/ytimesy-pty/${"f".repeat(32)}`, "100", "30", "/workspace", "echo 'hi'; rm -rf /"]);
		assert.doesNotMatch(args[18], /rm -rf/);
		assert.match(args[18], /stty cols "\$YTIMESY_PTY_COLS" rows "\$YTIMESY_PTY_ROWS"/);
	});

	it("resizes and hangs up through the PTY's recorded terminal", () => {
		const resize = ptyResizeArgs(ID, "a".repeat(32), 132, 43);
		assert.deepEqual(resize.slice(0, 5), ["exec", "--user", "agent", "ytimesy-ws-abcd1234", "bash"]);
		assert.match(resize[6], /stty -F "\$tty" cols "\$2" rows "\$3"/);
		assert.deepEqual(resize.slice(7), ["workspace-pty-resize", `/tmp/ytimesy-pty/${"a".repeat(32)}`, "132", "43"]);
		const hangup = ptyHangupArgs(ID, "a".repeat(32));
		assert.match(hangup[6], /pkill -HUP -t/);
		assert.deepEqual(hangup.slice(7), ["workspace-pty-hangup", `/tmp/ytimesy-pty/${"a".repeat(32)}`, "hangup"]);
	});

	it("finds the container's IPv4 address and relays to loopback through docker exec", () => {
		assert.deepEqual(containerAddressArgs(ID), [
			"container",
			"inspect",
			"--format",
			"{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}",
			"--",
			"ytimesy-ws-abcd1234",
		]);
		assert.equal(containerAddress(" 172.17.0.5 \n"), "172.17.0.5");
		assert.equal(containerAddress("  \n"), null);
		assert.equal(containerAddress("127.0.0.1"), null);
		const relay = portRelayArgs(ID, 5173);
		assert.deepEqual(relay.slice(0, 7), ["exec", "--interactive", "--user", "agent", "ytimesy-ws-abcd1234", "node", "-e"]);
		assert.equal(relay[8], "5173");
	});
});

/** A docker double: inspect answers running, everything else exits 0; calls are recorded. */
const fakeDocker = (calls, { address = "172.17.0.9" } = {}) => async (args) => {
	calls.push(args);
	if (args[0] === "container" && args[2] === "--format") return { exitCode: 0, stdout: Buffer.from(`${address} `), stderr: Buffer.alloc(0) };
	if (args[0] === "container" && args[1] === "inspect")
		return { exitCode: 0, stdout: Buffer.from(JSON.stringify([{ State: { Running: true, Paused: false }, Config: { Labels: {} } }])), stderr: Buffer.alloc(0) };
	return { exitCode: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
};

const fakeChild = () => {
	const child = new EventEmitter();
	child.stdin = new PassThrough();
	child.stdout = new PassThrough();
	child.stderr = new PassThrough();
	child.kill = () => child.emit("close", null, "SIGTERM");
	return child;
};

describe("createWorkspaces v1.1", () => {
	it("opens a PTY with docker exec and resizes it", async () => {
		const calls = [];
		const spawned = [];
		const workspaces = createWorkspaces({
			docker: fakeDocker(calls),
			runtime: "runc",
			capacity: 2,
			spawnDocker: (args) => {
				const child = fakeChild();
				spawned.push({ args, child });
				return child;
			},
		});
		const pty = await workspaces.openPty(ID, { session: "b".repeat(32), cols: 80, rows: 24, cwd: "/workspace", command: "bash" });
		assert.deepEqual(spawned[0].args, ptyArgs(ID, { session: "b".repeat(32), cols: 80, rows: 24, cwd: "/workspace", command: "bash" }));
		await pty.resize(100, 50);
		assert.deepEqual(calls.at(-1), ptyResizeArgs(ID, "b".repeat(32), 100, 50));
		const exited = pty.exited;
		spawned[0].child.emit("close", 0, null);
		assert.equal(await exited, 0);
		await pty.close();
		assert.equal(calls.at(-1).at(-1), "cleanup");
	});

	it("connects to the container's address, or relays inside it when nothing listens there", async () => {
		const calls = [];
		const relayed = [];
		const tried = [];
		const workspaces = createWorkspaces({
			docker: fakeDocker(calls),
			runtime: "runc",
			capacity: 2,
			connectTcp: (port, host) => {
				tried.push([host, port]);
				const socket = new PassThrough();
				queueMicrotask(() => socket.emit("error", Object.assign(new Error("refused"), { code: "ECONNREFUSED" })));
				return socket;
			},
			spawnDocker: (args) => {
				relayed.push(args);
				return fakeChild();
			},
		});
		const stream = await workspaces.connectPort(ID, 5173);
		assert.deepEqual(tried, [["172.17.0.9", 5173]]);
		assert.deepEqual(relayed, [portRelayArgs(ID, 5173)]);
		assert.equal(typeof stream.write, "function");
	});

	it("never connects to the host's loopback", async () => {
		const workspaces = createWorkspaces({ docker: fakeDocker([], { address: "" }), runtime: "runc", capacity: 2, connectTcp: () => assert.fail("no connect") });
		await assert.rejects(workspaces.connectPort(ID, 8000), /no network address/);
	});
});

/** A stand-in for a workspace container's dev server: HTTP plus a WebSocket echo. */
async function withContainerServer(run) {
	const seen = [];
	const server = createServer(async (request, response) => {
		const chunks = [];
		for await (const chunk of request) chunks.push(chunk);
		seen.push({ method: request.method, url: request.url, headers: request.headers, body: Buffer.concat(chunks).toString() });
		response.writeHead(201, { "content-type": "text/plain", "x-app": "yes" });
		response.end(`served ${request.url}`);
	});
	server.on("upgrade", (request, socket, head) => {
		seen.push({ upgrade: request.url, headers: request.headers });
		const connection = acceptWebSocket(request, socket, head);
		connection?.on("message", (data) => connection.send(`hmr:${data}`));
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	try {
		await run({ port: server.address().port, seen });
	} finally {
		server.closeAllConnections?.();
		server.close();
	}
}

/** The host server with workspaces whose PTY and ports are test doubles. */
async function withHost(workspaces, run) {
	const server = createWorkspaceHostServer({ publicKey: edge.publicKey, workspaces, log: { error() {} } });
	const sockets = new Set();
	server.on("connection", (socket) => sockets.add(socket));
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	try {
		await run(server.address().port);
	} finally {
		for (const socket of sockets) socket.destroy();
		server.close();
	}
}

const upgrade = (port, target, headers) =>
	new Promise((resolve, reject) => {
		const outgoing = httpRequest({ host: "127.0.0.1", port, path: target, headers, agent: false });
		outgoing.on("upgrade", (response, socket, head) => resolve({ response, connection: webSocketConnection(socket, { role: "client", head }) }));
		outgoing.on("response", async (response) => {
			const chunks = [];
			for await (const chunk of response) chunks.push(chunk);
			resolve({ response, body: JSON.parse(Buffer.concat(chunks).toString() || "{}") });
		});
		outgoing.on("error", reject);
		outgoing.end();
	});

const nextMessage = (connection) => new Promise((resolve) => connection.once("message", (data, binary) => resolve({ text: data.toString(), binary })));

function fakePtyWorkspaces() {
	const record = { writes: [], resizes: [], closed: 0, opened: [] };
	const output = new PassThrough();
	let exit;
	const workspaces = {
		openPty: async (id, request) => {
			record.opened.push({ id, ...request });
			return {
				output,
				write: (bytes) => record.writes.push(Buffer.from(bytes).toString()),
				resize: async (cols, rows) => record.resizes.push([cols, rows]),
				close: async () => {
					record.closed++;
				},
				exited: new Promise((resolve) => {
					exit = resolve;
				}),
			};
		},
	};
	return { workspaces, record, output, exit: (code) => exit(code) };
}

describe("PTY over a signed WebSocket", () => {
	const target = `/v1/workspaces/${ID}/pty?cols=90&rows=30`;

	it("refuses an unsigned or replayed upgrade with 403", async () => {
		const { workspaces, record } = fakePtyWorkspaces();
		await withHost(workspaces, async (port) => {
			const unsigned = await upgrade(port, target, WS_HEADERS);
			assert.equal(unsigned.response.statusCode, 403);
			assert.match(unsigned.body.error, /forbidden/);
			const headers = { ...WS_HEADERS, ...signedHeaders(edge.privateKey, "GET", target, "") };
			const first = await upgrade(port, target, headers);
			assert.equal(first.response.statusCode, 101);
			first.connection.socket.destroy();
			const replay = await upgrade(port, target, headers);
			assert.equal(replay.response.statusCode, 403);
			assert.match(replay.body.error, /replayed/);
			// A signature over another target does not open this one.
			const other = await upgrade(port, target, { ...WS_HEADERS, ...signedHeaders(edge.privateKey, "GET", `/v1/workspaces/${ID}/pty`, "") });
			assert.equal(other.response.statusCode, 403);
			assert.equal(record.opened.length, 1);
		});
	});

	it("relays input, output, resize and exit", async () => {
		const { workspaces, record, output, exit } = fakePtyWorkspaces();
		await withHost(workspaces, async (port) => {
			const { response, connection } = await upgrade(port, target, { ...WS_HEADERS, ...signedHeaders(edge.privateKey, "GET", target, "") });
			assert.equal(response.statusCode, 101);
			assert.equal(record.opened[0].id, ID);
			assert.deepEqual([record.opened[0].cols, record.opened[0].rows], [90, 30]);
			connection.send(Buffer.from("echo hi\r"), true);
			connection.send(JSON.stringify({ type: "resize", cols: 132, rows: 43 }));
			output.write("hi\r\n");
			assert.deepEqual(await nextMessage(connection), { text: "hi\r\n", binary: true });
			// Input and output are independent streams: wait for the host to read both frames.
			for (let tries = 0; tries < 50 && record.resizes.length === 0; tries++) await new Promise((resolve) => setTimeout(resolve, 10));
			assert.deepEqual(record.writes, ["echo hi\r"]);
			assert.deepEqual(record.resizes, [[132, 43]]);
			const closed = new Promise((resolve) => connection.once("close", resolve));
			const exitMessage = nextMessage(connection);
			exit(0);
			assert.deepEqual(JSON.parse((await exitMessage).text), { type: "exit", code: 0 });
			assert.equal(await closed, 1000);
		});
	});

	it("closes the PTY when the edge disconnects", async () => {
		const { workspaces, record } = fakePtyWorkspaces();
		await withHost(workspaces, async (port) => {
			const { connection } = await upgrade(port, target, { ...WS_HEADERS, ...signedHeaders(edge.privateKey, "GET", target, "") });
			connection.close(1000);
			for (let tries = 0; tries < 50 && record.closed === 0; tries++) await new Promise((resolve) => setTimeout(resolve, 10));
			assert.equal(record.closed, 1);
		});
	});

	it("answers a plain GET on /pty with 426", () =>
		withHost(fakePtyWorkspaces().workspaces, async (port) => {
			const response = await fetch(`http://127.0.0.1:${port}${target}`, { headers: signedHeaders(edge.privateKey, "GET", target, "") });
			assert.equal(response.status, 426);
		}));
});

describe("HTTP proxy to a workspace port", () => {
	const portWorkspaces = (containerPort, record = []) => ({
		connectPort: async (id, port) => {
			record.push([id, port]);
			return connect(containerPort, "127.0.0.1");
		},
	});

	it("forwards a signed request with its path, query, body and host, and streams the answer back", () =>
		withContainerServer(async ({ port: containerPort, seen }) => {
			const record = [];
			await withHost(portWorkspaces(containerPort, record), async (port) => {
				const target = `/v1/workspaces/${ID}/http/8000/api/items?page=2`;
				const response = await fetch(`http://127.0.0.1:${port}${target}`, {
					method: "POST",
					body: "hello body",
					headers: {
						...signedHeaders(edge.privateKey, "POST", target, ""),
						"content-type": "text/plain",
						cookie: "app=1",
						"x-ytimesy-forwarded-host": "ytimesy-pv-0123456789abcdef01234567-8000.preview.example",
					},
				});
				assert.equal(response.status, 201);
				assert.equal(response.headers.get("x-app"), "yes");
				assert.equal(await response.text(), "served /api/items?page=2");
				assert.deepEqual(record, [[ID, 8000]]);
				const [request] = seen;
				assert.equal(request.method, "POST");
				assert.equal(request.body, "hello body");
				assert.equal(request.headers.host, "ytimesy-pv-0123456789abcdef01234567-8000.preview.example");
				assert.equal(request.headers["x-forwarded-proto"], "https");
				assert.equal(request.headers.cookie, "app=1");
				for (const name of Object.keys(request.headers)) assert.doesNotMatch(name, /^x-ytimesy-/);
			});
		}));

	it("refuses unsigned requests and ports outside the allowed range", () =>
		withContainerServer(async ({ port: containerPort, seen }) => {
			await withHost(portWorkspaces(containerPort), async (port) => {
				const target = `/v1/workspaces/${ID}/http/8000/`;
				assert.equal((await fetch(`http://127.0.0.1:${port}${target}`)).status, 403);
				const ssh = `/v1/workspaces/${ID}/http/22/`;
				const refused = await fetch(`http://127.0.0.1:${port}${ssh}`, { headers: signedHeaders(edge.privateKey, "GET", ssh, "") });
				assert.equal(refused.status, 400);
				assert.equal(seen.length, 0);
			});
		}));

	it("answers 502 when the workspace port cannot be reached", () =>
		withHost({ connectPort: async () => Promise.reject(new Error("nothing listens")) }, async (port) => {
			const target = `/v1/workspaces/${ID}/http/8000/`;
			const response = await fetch(`http://127.0.0.1:${port}${target}`, { headers: signedHeaders(edge.privateKey, "GET", target, "") });
			assert.equal(response.status, 502);
		}));

	it("passes a signed WebSocket upgrade (hot reload) through to the workspace", () =>
		withContainerServer(async ({ port: containerPort, seen }) => {
			await withHost(portWorkspaces(containerPort), async (port) => {
				const target = `/v1/workspaces/${ID}/http/5173/__hmr?token=t`;
				const { response, connection } = await upgrade(port, target, {
					...WS_HEADERS,
					...signedHeaders(edge.privateKey, "GET", target, ""),
					"x-ytimesy-forwarded-host": "ytimesy-pv-0123456789abcdef01234567-5173.preview.example",
				});
				assert.equal(response.statusCode, 101);
				connection.send("ping");
				assert.deepEqual(await nextMessage(connection), { text: "hmr:ping", binary: false });
				assert.equal(seen[0].upgrade, "/__hmr?token=t");
				assert.equal(seen[0].headers.host, "ytimesy-pv-0123456789abcdef01234567-5173.preview.example");
				for (const name of Object.keys(seen[0].headers)) assert.doesNotMatch(name, /^x-ytimesy-/);
				connection.socket.destroy();
			});
		}));

	it("drops hop-by-hop and signing headers, and an invalid forwarded host", () => {
		const headers = proxyRequestHeaders(
			{
				connection: "keep-alive, x-drop",
				"keep-alive": "timeout=5",
				"x-drop": "1",
				"proxy-authorization": "secret",
				"x-ytimesy-runner-nonce": "n",
				"x-ytimesy-forwarded-host": "bad host\r\nx: y",
				accept: "text/html",
			},
			"172.17.0.9:8000",
		);
		assert.deepEqual(headers, { accept: "text/html", host: "172.17.0.9:8000" });
	});
});
