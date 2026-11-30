import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { randomBytes } from "node:crypto";
import { it } from "node:test";
import { WebSocket } from "ws";
import { MAX_MESSAGE_BYTES, acceptWebSocket, webSocketConnection } from "./websocket.mjs";

async function withEchoServer(run) {
	const server = createServer();
	const sockets = new Set();
	server.on("connection", (socket) => {
		sockets.add(socket);
		socket.once("close", () => sockets.delete(socket));
	});
	server.on("upgrade", (incoming, socket, head) => {
		const connection = acceptWebSocket(incoming, socket, head);
		if (!connection) return;
		connection.on("error", () => {});
		connection.on("message", (data, binary) => connection.send(data, { binary }));
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	try {
		await run(`ws://127.0.0.1:${server.address().port}`);
	} finally {
		for (const socket of sockets) socket.destroy();
		await new Promise((resolve) => server.close(resolve));
	}
}

it("negotiates binary without compression and echoes fragmented text and binary", () =>
	withEchoServer(async (url) => {
		const client = new WebSocket(url, ["chat", "binary"]);
		await once(client, "open");
		assert.equal(client.protocol, "binary");
		assert.equal(client.extensions, "");
		const text = once(client, "message");
		const pong = once(client, "pong");
		client.send("frag", { fin: false });
		client.ping("ping");
		client.send("mented");
		assert.deepEqual(await text, [Buffer.from("fragmented"), false]);
		assert.deepEqual(await pong, [Buffer.from("ping")]);
		const bytes = Buffer.from([0, 255, 42]);
		const binary = once(client, "message");
		client.send(bytes);
		assert.deepEqual(await binary, [bytes, true]);
	}));

it("rejects a draft version and an invalid key", () => withEchoServer(async (url) => {
	for (const headers of [{ "sec-websocket-version": "8" }, { "sec-websocket-key": "short" }]) {
		const status = await new Promise((resolve, reject) => {
			const outgoing = request(url.replace(/^ws:/, "http:"), { headers: {
				connection: "Upgrade",
				upgrade: "websocket",
				"sec-websocket-key": randomBytes(16).toString("base64"),
				"sec-websocket-version": "13",
				...headers,
			} });
			outgoing.on("response", (response) => { response.resume(); resolve(response.statusCode); });
			outgoing.on("upgrade", (_response, socket) => { socket.destroy(); reject(new Error("unexpected upgrade")); });
			outgoing.on("error", reject);
			outgoing.end();
		});
		assert.equal(status, 400);
	}
}));

it("enforces the 16 MiB limit across fragments", () => withEchoServer(async (url) => {
	const client = new WebSocket(url, { perMessageDeflate: false });
	await once(client, "open");
	const closed = once(client, "close");
	client.send(Buffer.alloc(MAX_MESSAGE_BYTES), { fin: false });
	client.send(Buffer.of(42));
	assert.equal((await closed)[0], 1009);
}));

it("preserves the raw upgrade helper used by the interactive integration test", () =>
	withEchoServer(async (url) => {
		const outgoing = request(url.replace(/^ws:/, "http:"), { headers: {
			connection: "Upgrade",
			upgrade: "websocket",
			"sec-websocket-key": randomBytes(16).toString("base64"),
			"sec-websocket-version": "13",
		} });
		outgoing.end();
		const [, socket, head] = await once(outgoing, "upgrade");
		const client = webSocketConnection(socket, { role: "client", head });
		assert.equal(client.open, true);
		const echoed = new Promise((resolve) => client.once("message", (...args) => resolve(args)));
		client.send("test helper");
		assert.deepEqual(await echoed, [Buffer.from("test helper"), false]);
		const closed = new Promise((resolve) => client.once("close", (...args) => resolve(args)));
		client.close(4001, "bye");
		assert.deepEqual(await closed, [4001, "bye"]);
	}));
