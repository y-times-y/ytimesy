import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	HUB_MAX_CONNECTS_PER_10_MIN,
	HUB_MAX_REPLACES_PER_10_MIN,
	readLines,
} from "../../../domain/device-hub-protocol";
import {
	CHAT,
	DEVICE,
	type FakeDevice,
	type HubHarness,
	startHubHarness,
	USER,
} from "./test-harness";

/**
 * The DeviceHub under miniflare (workerd locally): connection, presence,
 * push, revocation, and the live-read relay with a fake device and a fake
 * viewer. The database is a counting stand-in, so "how many queries" is a
 * measurement here, not a guess.
 */
let harness: HubHarness;
beforeAll(async () => {
	harness = await startHubHarness({ fast: true });
}, 60_000);
afterAll(async () => {
	await harness?.dispose();
});

const devices: FakeDevice[] = [];
async function device(input: Parameters<HubHarness["connectDevice"]>[0] = {}) {
	const next = await harness.connectDevice(input);
	devices.push(next);
	return next;
}
const other = "33333333-3333-4333-8333-333333333333";
const reset = async () => {
	for (const d of devices.splice(0)) {
		try {
			d.close();
		} catch {}
	}
	harness.state.revoked.clear();
	// Let the previous test's offline grace period (shortened) pass, then count from zero.
	await new Promise((resolve) => setTimeout(resolve, 900));
	harness.state.presence.length = 0;
	harness.state.offline.length = 0;
	for (const key of Object.keys(harness.state.calls))
		harness.state.calls[key] = 0;
};

/** Serves a request the way a computer does: one data frame, then end. */
function serveWith(
	d: FakeDevice,
	answer: (req: { reqId: string; args: unknown }) => string[] | "silent",
) {
	d.socket.on("message", (data) => {
		const text = data.toString();
		if (text === "pong") return;
		const frame = JSON.parse(text);
		if (frame.t !== "req") return;
		const lines = answer({ reqId: frame.reqId, args: frame.args });
		if (lines === "silent") return;
		for (const piece of lines)
			d.send({ t: "chunk", reqId: frame.reqId, data: piece });
		d.send({ t: "end", reqId: frame.reqId });
	});
}

describe("connection and presence", () => {
	it("refuses a connection without a valid identity, for a revoked device, and for an expired identity", async () => {
		await reset();
		const forged = await device({ token: "ytdi1.e30.AAAA" });
		expect(forged.opened).toEqual({ ok: false, status: 401 });
		harness.state.revoked.add(DEVICE);
		const revoked = await device();
		expect(revoked.opened).toEqual({ ok: false, status: 403 });
		harness.state.revoked.clear();
		const expired = await device({
			token: await harness.identity(USER, DEVICE, Date.now() - 1_000),
		});
		expect(expired.opened).toEqual({ ok: false, status: 401 });
	});

	it("welcomes a computer, records it online with its capabilities in ONE database write, and answers pings without running code", async () => {
		await reset();
		const d = await device();
		expect(d.opened.ok).toBe(true);
		const welcome = await d.waitForFrame("hello_ack");
		expect(welcome.window).toBe(4);
		expect(welcome.frameBytes).toBe(256 * 1024);
		d.hello({
			capabilities: { providers: ["codex"], folders: [] },
			publicKey: "k".repeat(43),
		});
		await d.waitFor(() => harness.state.presence.length === 1);
		expect(harness.state.presence[0]).toMatchObject({
			userId: USER,
			deviceId: DEVICE,
			name: "Test computer",
			capabilities: { providers: ["codex"], folders: [] },
		});
		const before = (await harness.hubState()).messages;
		for (let i = 0; i < 5; i++) d.send("ping");
		await d.waitFor(() => d.pongs.length === 5);
		const after = await harness.hubState();
		// The runtime answered the pings: the class saw none of them.
		expect(after.messages).toBe(before);
		expect(after.online).toBe(true);
		expect(after.lastPingAgeMs).not.toBeNull();
		expect(harness.state.presence).toHaveLength(1);
	});

	it("writes presence only on a change or at the slow interval, never per message", async () => {
		await reset();
		const d = await device();
		d.hello({ capabilities: { providers: [] } });
		await d.waitFor(() => harness.state.presence.length === 1);
		// 20 presence frames with nothing changed, inside the interval: no writes.
		for (let i = 0; i < 20; i++)
			d.send({ t: "presence", running: 0, capabilities: { providers: [] } });
		await new Promise((resolve) => setTimeout(resolve, 250));
		expect(harness.state.presence).toHaveLength(1);
		// A changed capability is written at once.
		d.send({ t: "presence", running: 1, capabilities: { providers: ["x"] } });
		await d.waitFor(() => harness.state.presence.length === 2);
		// Past the (shortened) interval a quiet presence is the periodic check.
		await new Promise((resolve) => setTimeout(resolve, 800));
		d.send({ t: "presence", running: 1, capabilities: { providers: ["x"] } });
		await d.waitFor(() => harness.state.presence.length === 3);
	});

	it("closes a computer revoked at its next presence write (the periodic check), and at once on the server's call", async () => {
		await reset();
		const d = await device();
		d.hello();
		await d.waitFor(() => harness.state.presence.length === 1);
		harness.state.revoked.add(DEVICE);
		await new Promise((resolve) => setTimeout(resolve, 800));
		d.send({ t: "presence", running: 0 });
		expect((await d.waitForClose()).code).toBe(4003);
		harness.state.revoked.clear();
		const again = await device();
		again.hello();
		await again.waitFor(() => harness.state.presence.length >= 2);
		const response = await harness.post("/device-hub/v1/revoke", {
			deviceId: DEVICE,
		});
		expect(response.status).toBe(200);
		expect((await again.waitForClose()).code).toBe(4003);
	});

	it("a second connection replaces the first, which closes with 4000 and does not mark the computer offline", async () => {
		await reset();
		const first = await device();
		first.hello();
		await first.waitFor(() => harness.state.presence.length === 1);
		const second = await device();
		second.hello();
		expect((await first.waitForClose()).code).toBe(4000);
		await new Promise((resolve) => setTimeout(resolve, 900));
		expect(harness.state.offline).toEqual([]);
		expect((await harness.hubState()).online).toBe(true);
		// The push reaches the new connection only.
		await harness.notify();
		expect((await second.waitForFrame("wake")).why).toBe("turn");
		expect(first.frames.some((f) => f.t === "wake")).toBe(false);
	});

	it("a newer connection from the same computer always replaces the old one, and replacements do not use up the reconnect limit", async () => {
		const id = "44444444-4444-4444-8444-444444444444";
		let previous = await harness.connectDevice({ deviceId: id });
		expect(previous.opened.ok).toBe(true);
		previous.hello();
		// More than the plain reconnect limit, each one replacing the last.
		for (let i = 0; i < HUB_MAX_CONNECTS_PER_10_MIN + 10; i++) {
			const next = await harness.connectDevice({ deviceId: id });
			expect(next.opened).toEqual({ ok: true });
			next.hello();
			expect((await previous.waitForClose()).code).toBe(4000);
			previous = next;
		}
		previous.close();
	}, 60_000);

	it("a flapping or hostile client cannot lock the real computer out: refused attempts are not counted and the door reopens after a short floor", async () => {
		const id = "55555555-5555-4555-8555-555555555555";
		let live = await harness.connectDevice({ deviceId: id });
		let refused = 0;
		for (let i = 0; i < HUB_MAX_REPLACES_PER_10_MIN + 6; i++) {
			const next = await harness.connectDevice({ deviceId: id });
			if (next.opened.ok) live = next;
			else {
				expect(next.opened.status).toBe(429);
				refused++;
			}
		}
		// The global abuse bound still holds...
		expect(refused).toBeGreaterThanOrEqual(3);
		// ...but the real app is back in after the (shortened) floor, not 10 minutes.
		await new Promise((resolve) => setTimeout(resolve, 600));
		const real = await harness.connectDevice({ deviceId: id });
		expect(real.opened).toEqual({ ok: true });
		real.close();
		live.close();
	}, 90_000);

	it("marks a computer offline after the grace period, but not for a quick reconnect", async () => {
		await reset();
		const d = await device();
		d.hello();
		await d.waitFor(() => harness.state.presence.length === 1);
		d.vanish();
		await new Promise((resolve) => setTimeout(resolve, 150));
		const back = await device();
		back.hello();
		await new Promise((resolve) => setTimeout(resolve, 900));
		expect(harness.state.offline).toEqual([]);
		back.vanish();
		await d.waitFor(() => harness.state.offline.length === 1, 4_000);
		expect(harness.state.offline).toEqual([DEVICE]);
		expect((await harness.hubState()).online).toBe(false);
	});

	it("rejects a binary frame, an oversized frame and a bad frame with their own close codes", async () => {
		await reset();
		const a = await device();
		a.socket.send(Buffer.from([1, 2, 3]));
		expect((await a.waitForClose()).code).toBe(4010);
		const b = await device();
		b.send("{not json");
		expect((await b.waitForClose()).code).toBe(4010);
		const c = await device();
		c.send(`{"t":"chunk","reqId":"x","data":"${"a".repeat(1_100_000)}"}`);
		expect((await c.waitForClose()).code).toBe(4009);
	});
});

describe("the push", () => {
	it("tells a connected computer to claim, and says so when no one is listening", async () => {
		await reset();
		const none = await harness.notify();
		expect(await none.json()).toEqual({ delivered: false });
		const d = await device();
		d.hello();
		await d.waitFor(() => harness.state.presence.length === 1);
		const response = await harness.notify(DEVICE, "inbox");
		expect(await response.json()).toEqual({ delivered: true });
		expect((await d.waitForFrame("wake")).why).toBe("inbox");
	});

	it("costs no database query: a push and 50 pings leave the counters where they were", async () => {
		await reset();
		const d = await device();
		d.hello();
		await d.waitFor(() => harness.state.presence.length === 1);
		const before = { ...harness.state.calls };
		for (let i = 0; i < 50; i++) d.send("ping");
		for (let i = 0; i < 10; i++) await harness.notify();
		await d.waitFor(() => d.frames.filter((f) => f.t === "wake").length === 10);
		expect(harness.state.calls).toEqual(before);
	});
});

describe("a live read", () => {
	it("relays a signed request to the computer and streams its lines back, ending with an end line", async () => {
		await reset();
		const d = await device();
		d.hello();
		serveWith(d, ({ args }) => [
			`${JSON.stringify({ t: "result", data: { echoed: args } })}\n`,
		]);
		await d.waitFor(() => harness.state.presence.length === 1);
		const response = await harness.read({ op: "page", args: { turns: 4 } });
		expect(response.status).toBe(200);
		const lines = [];
		for await (const line of readLines(response.body as never))
			lines.push(line);
		expect(lines).toEqual([
			{ t: "result", data: { echoed: { turns: 4 } } },
			{ t: "end", ms: expect.any(Object) },
		]);
		const req = d.frames.find((f) => f.t === "req");
		expect(req).toMatchObject({ window: 4 });
	});

	it("says where the time went: the edge's hops before the stream, the computer's on the end line", async () => {
		await reset();
		const d = await device();
		d.hello();
		d.socket.on("message", (data) => {
			const text = data.toString();
			if (text === "pong") return;
			const frame = JSON.parse(text);
			if (frame.t !== "req") return;
			d.send({
				t: "chunk",
				reqId: frame.reqId,
				data: `${JSON.stringify({ t: "result", data: {} })}\n`,
			});
			d.send({ t: "end", reqId: frame.reqId, ms: 7 });
		});
		await d.waitFor(() => harness.state.presence.length === 1);
		const response = await harness.read({ op: "page" });
		expect(response.headers.get("server-timing")).toMatch(
			/^verify;dur=[\d.]+, hub;dur=[\d.]+$/,
		);
		const lines = [];
		for await (const line of readLines(response.body as never))
			lines.push(line);
		expect(lines.at(-1)).toEqual({
			t: "end",
			ms: { computer: 7, first: expect.any(Number), total: expect.any(Number) },
		});
	});

	it("answers 404 computer-off when the computer is not connected", async () => {
		await reset();
		const response = await harness.read({ op: "page" });
		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({ error: "computer-off" });
	});

	it("refuses a forged, expired, replayed or argument-swapped envelope, and a call without the delivery signature", async () => {
		await reset();
		const d = await device();
		d.hello();
		serveWith(d, () => [`{"t":"result","data":1}\n`]);
		await d.waitFor(() => harness.state.presence.length === 1);
		// Expired: signed in the past.
		const expired = await harness.read({
			op: "page",
			now: Date.now() - 120_000,
		});
		expect(expired.status).toBe(401);
		// Replay: the very same envelope twice.
		const first = await harness.read({ op: "page" });
		expect(first.status).toBe(200);
		await first.text();
		const replayEnvelope = d.frames.find((f) => f.t === "req");
		const replay = await harness.read({
			op: "page",
			envelope: (replayEnvelope as { envelope: string }).envelope,
		});
		expect(replay.status).toBe(409);
		expect(await replay.json()).toEqual({ error: "replayed" });
		// Arguments changed after signing: the digest no longer matches.
		const forged = await harness.read({ op: "page", args: { turns: 1 } });
		expect(forged.status).toBe(200);
		await forged.text();
		const swapped = await harness.post("/device-hub/v1/read", {
			envelope: (replayEnvelope as { envelope: string }).envelope,
			args: { turns: 30 },
		});
		expect([401, 403, 409]).toContain(swapped.status);
		// No delivery signature at all: the edge Worker never trusted it.
		const bare = await fetch(`${harness.url}/device-hub/v1/read`, {
			method: "POST",
			body: JSON.stringify({ envelope: "x", args: {} }),
		});
		expect(bare.status).toBe(401);
		// Another key's envelope.
		const forgedKey = await harness.read({
			op: "page",
			envelope: "ytrq1.e30.AAAA",
		});
		expect(forgedKey.status).toBe(401);
	});

	it("a request for another computer reaches that computer, never this one", async () => {
		await reset();
		const mine = await device();
		mine.hello();
		serveWith(mine, () => [`{"t":"result","data":"mine"}\n`]);
		await mine.waitFor(() => harness.state.presence.length === 1);
		const response = await harness.read({ op: "page", deviceId: other });
		expect(response.status).toBe(404);
		expect(mine.frames.some((f) => f.t === "req")).toBe(false);
	});

	it("fails the stream with device-disconnected when the computer vanishes mid-stream", async () => {
		await reset();
		const d = await device();
		d.hello();
		d.socket.on("message", (data) => {
			const text = data.toString();
			if (text === "pong") return;
			const frame = JSON.parse(text);
			if (frame.t !== "req") return;
			d.send({
				t: "chunk",
				reqId: frame.reqId,
				data: `{"t":"delta","data":1}\n`,
			});
			setTimeout(() => d.vanish(), 50);
		});
		await d.waitFor(() => harness.state.presence.length === 1);
		const response = await harness.read({ op: "subscribe", args: { rev: 0 } });
		const lines = [];
		for await (const line of readLines(response.body as never))
			lines.push(line);
		expect(lines[0]).toEqual({ t: "delta", data: 1 });
		expect(lines.at(-1)).toEqual({ t: "error", code: "device-disconnected" });
	});

	it("fails with slow-computer when the computer never answers, and tells it to cancel", async () => {
		await reset();
		const d = await device();
		d.hello();
		serveWith(d, () => "silent");
		await d.waitFor(() => harness.state.presence.length === 1);
		const response = await harness.read({ op: "page" });
		const lines = [];
		for await (const line of readLines(response.body as never))
			lines.push(line);
		expect(lines).toEqual([{ t: "error", code: "slow-computer" }]);
		await d.waitForFrame("cancel");
	});

	it("gives a computer that holds (a person is being asked) more time than the first-byte timeout", async () => {
		await reset();
		const d = await device();
		d.hello();
		d.socket.on("message", (data) => {
			const text = data.toString();
			if (text === "pong") return;
			const frame = JSON.parse(text);
			if (frame.t !== "req") return;
			d.send({ t: "hold", reqId: frame.reqId, ms: 3_000 });
			setTimeout(() => {
				d.send({
					t: "chunk",
					reqId: frame.reqId,
					data: `{"t":"result","data":"late"}\n`,
				});
				d.send({ t: "end", reqId: frame.reqId });
			}, 1_200);
		});
		await d.waitFor(() => harness.state.presence.length === 1);
		const response = await harness.read({ op: "page" });
		const lines = [];
		for await (const line of readLines(response.body as never))
			lines.push(line);
		expect(lines).toEqual([
			{ t: "result", data: "late" },
			{ t: "end", ms: expect.any(Object) },
		]);
	});

	it("passes the computer's error through as the last line (denied, not-found)", async () => {
		await reset();
		const d = await device();
		d.hello();
		d.socket.on("message", (data) => {
			const text = data.toString();
			if (text === "pong") return;
			const frame = JSON.parse(text);
			if (frame.t === "req")
				d.send({ t: "err", reqId: frame.reqId, code: "denied" });
		});
		await d.waitFor(() => harness.state.presence.length === 1);
		const response = await harness.read({ op: "page" });
		const lines = [];
		for await (const line of readLines(response.body as never))
			lines.push(line);
		expect(lines).toEqual([{ t: "error", code: "denied" }]);
	});

	it("applies backpressure: a stalled viewer stops the computer well short of the whole stream, and every frame arrives in order once it reads", async () => {
		await reset();
		const d = await device();
		d.hello();
		const total = 100;
		let sent = 0;
		let credit = 0;
		const big = (n: number) =>
			`${JSON.stringify({ t: "delta", data: { n, pad: "x".repeat(200_000) } })}\n`;
		function pump(reqId: string) {
			while (credit > 0 && sent < total) {
				credit--;
				d.send({ t: "chunk", reqId, data: big(sent++) });
			}
			if (sent >= total) d.send({ t: "end", reqId });
		}
		d.socket.on("message", (data) => {
			const text = data.toString();
			if (text === "pong") return;
			const frame = JSON.parse(text);
			if (frame.t === "credit") {
				credit += frame.n;
				pump(frame.reqId);
			}
			if (frame.t === "req") {
				credit = frame.window;
				pump(frame.reqId);
			}
		});
		await d.waitFor(() => harness.state.presence.length === 1);
		const response = await harness.read({ op: "subscribe", args: { rev: 0 } });
		// The viewer reads nothing: 20 MB cannot be absorbed anywhere along the path.
		await new Promise((resolve) => setTimeout(resolve, 1_000));
		const stalledAt = sent;
		expect(stalledAt).toBeLessThan(total);
		// Reading drains everything, in order, ending with the end line.
		const seen: number[] = [];
		let last: unknown;
		for await (const line of readLines(response.body as never)) {
			if (line.t === "delta") seen.push((line.data as { n: number }).n);
			last = line;
		}
		expect(last).toEqual({ t: "end", ms: expect.any(Object) });
		expect(seen).toEqual(Array.from({ length: total }, (_, index) => index));
	}, 30_000);

	it("a viewer that leaves cancels the request on the computer", async () => {
		await reset();
		const d = await device();
		d.hello();
		d.socket.on("message", (data) => {
			const text = data.toString();
			if (text === "pong") return;
			const frame = JSON.parse(text);
			if (frame.t === "req")
				d.send({ t: "chunk", reqId: frame.reqId, data: `{"t":"ping"}\n` });
		});
		await d.waitFor(() => harness.state.presence.length === 1);
		const response = await harness.read({ op: "subscribe", args: { rev: 0 } });
		const reader = (response.body as ReadableStream<Uint8Array>).getReader();
		await reader.read();
		await reader.cancel();
		await d.waitForFrame("cancel");
		const end = Date.now() + 3_000;
		while ((await harness.hubState()).reads !== 0 && Date.now() < end)
			await new Promise((resolve) => setTimeout(resolve, 50));
		expect((await harness.hubState()).reads).toBe(0);
	});

	it("cuts a response over the size limit with too-large", async () => {
		await reset();
		const d = await device();
		d.hello();
		d.socket.on("message", (data) => {
			const text = data.toString();
			if (text === "pong") return;
			const frame = JSON.parse(text);
			if (frame.t !== "req") return;
			// 2 frames of just under 256 KB, then well past 4 MB in total is not
			// needed: a single frame over the data limit is enough to test the guard.
			d.send({ t: "chunk", reqId: frame.reqId, data: "y".repeat(300_000) });
		});
		await d.waitFor(() => harness.state.presence.length === 1);
		const response = await harness.read({ op: "page" });
		const lines = [];
		for await (const line of readLines(response.body as never))
			lines.push(line);
		expect(lines).toEqual([{ t: "error", code: "too-large" }]);
	});

	it("limits concurrent requests per computer", async () => {
		await reset();
		const d = await device();
		d.hello();
		serveWith(d, () => "silent");
		await d.waitFor(() => harness.state.presence.length === 1);
		const open = [];
		for (let i = 0; i < 8; i++) open.push(await harness.read({ op: "page" }));
		const ninth = await harness.read({ op: "page" });
		expect(ninth.status).toBe(429);
		expect(await ninth.json()).toEqual({ error: "busy" });
		for (const response of open) await response.body?.cancel();
	});

	it("keeps working after the object hibernates and wakes (state in storage, socket intact)", async () => {
		await reset();
		const d = await device();
		d.hello();
		serveWith(d, () => [`{"t":"result","data":"after-wake"}\n`]);
		await d.waitFor(() => harness.state.presence.length === 1);
		// Idle long enough for workerd to evict the object from memory.
		await new Promise((resolve) => setTimeout(resolve, 12_000));
		const response = await harness.read({ op: "page" });
		const lines = [];
		for await (const line of readLines(response.body as never))
			lines.push(line);
		expect(lines).toEqual([
			{ t: "result", data: "after-wake" },
			{ t: "end", ms: expect.any(Object) },
		]);
		d.send("ping");
		await d.waitFor(() => d.pongs.length === 1);
		expect(CHAT).toBeTruthy();
	}, 40_000);
});

describe("the chat-changed notice", () => {
	it("passes a computer's notice on once per chat per gap, with the chat id only, and keeps the socket", async () => {
		await reset();
		harness.state.changed.length = 0;
		const d = await device();
		d.hello();
		await d.waitFor(() => harness.state.presence.length === 1);
		d.send({ t: "changed", chatId: CHAT, n: 1 });
		d.send({ t: "changed", chatId: CHAT, n: 2 });
		d.send({ t: "changed", chatId: other.replace(/3/g, "4"), n: 1 });
		await d.waitFor(() => harness.state.changed.length >= 2);
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(harness.state.changed).toEqual([
			{ userId: USER, chatId: CHAT },
			{ userId: USER, chatId: other.replace(/3/g, "4") },
		]);
		// A thread's end is passed on right behind a change, once; a word this
		// server does not know is no end, and costs no connection.
		d.send({ t: "changed", chatId: CHAT, n: 0, ended: "finished" });
		d.send({ t: "changed", chatId: CHAT, n: 0, ended: "finished" });
		d.send({ t: "changed", chatId: other, n: 0, ended: "later" as never });
		await d.waitFor(() => harness.state.ended.length >= 1);
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(harness.state.ended).toEqual([
			{ userId: USER, deviceId: DEVICE, chatId: CHAT, end: "finished" },
		]);
		// A bad notice (not a chat id) is a bad frame, never trusted.
		d.send({ t: "changed", chatId: "not-a-chat", n: 1 });
		expect((await d.waitForClose()).code).toBe(4010);
	});
});

describe("a stale close never clears a newer connection", () => {
	it("a computer that came back while the offline write was in flight is written online again, last", async () => {
		const log: string[] = [];
		let offlineStarted = false;
		const slow = await startHubHarness({
			fast: true,
			ops: async (op) => {
				if (op === "present") log.push("present");
				if (op === "offline") {
					offlineStarted = true;
					log.push("offline-start");
					await new Promise((resolve) => setTimeout(resolve, 900));
					log.push("offline-done");
				}
				return undefined;
			},
		});
		try {
			const first = await slow.connectDevice();
			first.hello();
			await first.waitFor(() => log.includes("present"));
			first.vanish();
			// The grace period passes and the offline write starts (and is slow).
			await first.waitFor(() => offlineStarted, 4_000);
			const second = await slow.connectDevice();
			second.hello();
			await second.waitFor(() => log.includes("offline-done"), 4_000);
			await new Promise((resolve) => setTimeout(resolve, 600));
			// Whatever order the writes landed in, the database's last word is online.
			const last = log.filter((entry) => entry !== "offline-start").at(-1);
			expect(last).toBe("present");
			expect((await slow.hubState()).dbOnline).toBe(true);
			expect((await slow.hubState()).online).toBe(true);
			second.close();
		} finally {
			await slow.dispose();
		}
	}, 60_000);

	it("a hello whose write lands after a newer report's does not leave the older list of logins in the database", async () => {
		const landed: string[] = [];
		const slow = await startHubHarness({
			fast: true,
			ops: async (op, input) => {
				if (op !== "present") return undefined;
				const { providers } = input.capabilities as { providers: string[] };
				if (landed.length === 0 && providers.length === 1)
					await new Promise((resolve) => setTimeout(resolve, 600));
				landed.push(providers.join());
				return { active: true };
			},
		});
		try {
			const d = await slow.connectDevice();
			d.hello({ capabilities: { providers: ["anthropic"] } });
			d.send({
				t: "presence",
				running: 0,
				capabilities: { providers: ["anthropic", "claude-code"] },
			});
			await d.waitFor(() => landed.includes("anthropic"), 4_000);
			await new Promise((resolve) => setTimeout(resolve, 300));
			expect(landed.at(-1)).toBe("anthropic,claude-code");
			d.close();
		} finally {
			await slow.dispose();
		}
	}, 60_000);

	it("a replaced socket's late close does not start an offline write", async () => {
		const log: string[] = [];
		const quick = await startHubHarness({
			fast: true,
			ops: async (op) => {
				log.push(op);
				return undefined;
			},
		});
		try {
			const first = await quick.connectDevice();
			first.hello();
			await first.waitFor(() => log.includes("present"));
			const second = await quick.connectDevice();
			second.hello();
			expect((await first.waitForClose()).code).toBe(4000);
			await new Promise((resolve) => setTimeout(resolve, 1_200));
			expect(log.includes("offline")).toBe(false);
			expect((await quick.hubState()).dbOnline).toBe(true);
			second.close();
		} finally {
			await quick.dispose();
		}
	}, 60_000);
});
