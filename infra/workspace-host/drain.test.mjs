// A spot host is reclaimed with two minutes' notice (and, earlier, a rebalance recommendation): it must stop taking
// work, tell the edge, push every workspace's work-in-progress within the deadline, then exit. All of it runs against
// fakes: the instance metadata poller, the checkpoint fan-out, the heartbeat and the shutdown.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { memoryBackend } from "./memory-backend.mjs";
import { DRAIN_MARKER, createDrain, noticeDeadlineMs, resumeDrainIfMarked, startHeartbeats, watchSpotInterruption } from "./server.mjs";
import { createWorkspaces } from "./workspaces.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const target = (id) => ({ remote: "https://example.com/r.git", ref: `refs/ytimesy/wip/${id}`, message: "m" });
const host = (backend, options = {}) => createWorkspaces({ backend, capacity: 400, memoryAvailableMiB: () => 300_000, ...options });
const ids = (n) => Array.from({ length: n }, (_, i) => `ws${String(i).padStart(6, "0")}`);
const make = async (workspaces, list) => {
	for (const id of list) {
		await workspaces.create({ id, cpu: 1, memoryMiB: 1024, diskMiB: 4096 });
		await workspaces.checkpoint(id, target(id));
	}
};

describe("the interruption poller", () => {
	const imds = (events) => async (url) => {
		if (url.endsWith("/api/token")) return new Response("token");
		const hit = events.find(([suffix]) => url.endsWith(suffix));
		return hit ? new Response(hit[1], { status: hit[2] ?? 200 }) : new Response("", { status: 404 });
	};

	it("calls onRebalance once when EC2 recommends a rebalance, and never asks for it without a handler", async () => {
		const urls = [];
		const fetcher = async (url, init) => {
			urls.push(url);
			return imds([["/events/recommendations/rebalance", '{"noticeTime":"2026-12-07T04:00:00Z"}']])(url, init);
		};
		const seen = [];
		assert.equal(await watchSpotInterruption({ onNotice() {}, onRebalance: (text) => seen.push(text), fetcher, intervalMs: 5 }), true);
		while (seen.length === 0) await sleep(5);
		await sleep(30);
		assert.deepEqual(seen, ['{"noticeTime":"2026-12-07T04:00:00Z"}']);

		urls.length = 0;
		assert.equal(await watchSpotInterruption({ onNotice() {}, fetcher, intervalMs: 5 }), true);
		await sleep(30);
		assert.ok(urls.every((url) => !url.includes("rebalance")), "a poller with no rebalance handler does not ask for it");
	});

	it("still calls onNotice for the two-minute notice, even after a rebalance", async () => {
		const events = [["/events/recommendations/rebalance", "{}"]];
		const fetcher = imds(events);
		const notices = [];
		const rebalances = [];
		await watchSpotInterruption({ onNotice: (text) => notices.push(text), onRebalance: (text) => rebalances.push(text), fetcher, intervalMs: 5 });
		while (rebalances.length === 0) await sleep(5);
		events.push(["/meta-data/spot/instance-action", '{"action":"terminate","time":"2026-12-07T04:02:00Z"}']);
		while (notices.length === 0) await sleep(5);
		assert.deepEqual(notices, ['{"action":"terminate","time":"2026-12-07T04:02:00Z"}']);
		assert.equal(rebalances.length, 1);
	});
});

describe("the deadline a notice leaves", () => {
	const at = (iso) => Date.parse(iso);
	it("is the time left minus a grace, never more than 100 s nor less than 20 s", () => {
		const now = at("2026-12-07T04:00:00Z");
		assert.equal(noticeDeadlineMs('{"action":"terminate","time":"2026-12-07T04:02:00Z"}', now), 100_000);
		assert.equal(noticeDeadlineMs('{"action":"terminate","time":"2026-12-07T04:01:00Z"}', now), 45_000);
		assert.equal(noticeDeadlineMs('{"action":"terminate","time":"2026-12-07T04:00:10Z"}', now), 20_000);
		assert.equal(noticeDeadlineMs('{"action":"terminate","time":"2026-12-07T03:59:00Z"}', now), 20_000);
	});
	it("is 100 s when the notice has no readable time (SIGTERM, malformed text)", () => {
		const now = at("2026-12-07T04:00:00Z");
		assert.equal(noticeDeadlineMs(undefined, now), 100_000);
		assert.equal(noticeDeadlineMs("not json", now), 100_000);
		assert.equal(noticeDeadlineMs('{"action":"stop"}', now), 100_000);
	});
});

describe("draining", () => {
	it("refuses new workspaces, reports no free slots and says so, while the ones it holds keep working", async () => {
		const { backend } = memoryBackend();
		const workspaces = host(backend, { capacity: 5 });
		await make(workspaces, ["aaaa1111"]);
		assert.ok((await workspaces.health()).freeSlots > 0);
		assert.equal((await workspaces.health()).draining, undefined);

		workspaces.setDraining("rebalance");
		const health = await workspaces.health();
		assert.equal(health.draining, true);
		assert.equal(health.freeSlots, 0);
		assert.equal(health.capacity, health.workspaces, "a draining host advertises no room");
		await assert.rejects(workspaces.create({ id: "bbbb2222", cpu: 1, memoryMiB: 1024, diskMiB: 4096 }), /host draining/);
		// An existing workspace is still served (a running turn may finish), and its create is idempotent.
		assert.deepEqual(await workspaces.create({ id: "aaaa1111", cpu: 1, memoryMiB: 1024, diskMiB: 4096 }), { id: "aaaa1111", state: "running" });
		assert.equal((await workspaces.exec("aaaa1111", { command: "true" })).exitCode, 0);
	});

	it("says when it is only restarting, and a reclaim notice during the restart wins", async () => {
		const { backend } = memoryBackend();
		const workspaces = host(backend, { capacity: 5 });
		workspaces.setDraining("restart");
		assert.deepEqual([(await workspaces.health()).draining, (await workspaces.health()).restarting], [true, true]);
		workspaces.setDraining("terminate");
		assert.deepEqual([(await workspaces.health()).draining, (await workspaces.health()).restarting], [true, undefined]);
	});

	it("tells the edge in its heartbeat the moment it drains", async () => {
		const { backend } = memoryBackend();
		const workspaces = host(backend);
		const bodies = [];
		const fetcher = async (_url, init) => {
			bodies.push(JSON.parse(init.body));
			return new Response(JSON.stringify({ grant: "g2" }), { status: 200 });
		};
		const heartbeats = startHeartbeats({ url: "https://edge.test/beat", grant: "g1", workspaces, fetcher, start: false, onRejected() {} });
		await heartbeats.beat();
		workspaces.setDraining("terminate");
		await heartbeats.beat();
		assert.equal(bodies[0].draining, undefined);
		assert.equal(bodies[0].freeSlots > 0, true);
		assert.deepEqual([bodies[1].draining, bodies[1].freeSlots], [true, 0]);
	});
});

describe("the checkpoint fan-out", () => {
	it("never runs more than the concurrency cap at once", async () => {
		const { backend } = memoryBackend();
		let active = 0;
		let peak = 0;
		backend.checkpoint = async () => {
			active += 1;
			peak = Math.max(peak, active);
			await sleep(5);
			active -= 1;
			return { stdout: Buffer.from(`commit ${"a".repeat(40)}\npushed\n`), stderr: Buffer.alloc(0), exitCode: 0 };
		};
		const workspaces = host(backend);
		await make(workspaces, ids(40));
		const results = await workspaces.checkpointAll({ concurrency: 8, deadlineMs: 5_000 });
		assert.equal(results.length, 40);
		assert.ok(results.every((result) => result.pushed === true));
		assert.ok(peak <= 8 && peak > 1, `peak ${peak}`);
	});

	it("saves the machines that are running before the stopped ones, then the most recently used first", async () => {
		const { backend } = memoryBackend();
		const order = [];
		backend.checkpoint = async (id) => {
			order.push(id);
			return { stdout: Buffer.from(`commit ${"a".repeat(40)}\npushed\n`), stderr: Buffer.alloc(0), exitCode: 0 };
		};
		let clock = 1_000;
		const workspaces = host(backend, { now: () => clock });
		for (const id of ["old00001", "mid00001", "new00001", "stopped1"]) {
			clock += 100;
			await make(workspaces, [id]);
		}
		await backend.stop("stopped1");
		order.length = 0;
		await workspaces.checkpointAll({ concurrency: 1, deadlineMs: 5_000 });
		assert.deepEqual(order, ["new00001", "mid00001", "old00001", "stopped1"]);
	});

	const saved = () => ({ stdout: Buffer.from(`commit ${"a".repeat(40)}\npushed\n`), stderr: Buffer.alloc(0), exitCode: 0 });

	it("one failing or hanging workspace does not block the others, and the deadline cuts off what is left", async () => {
		const { backend } = memoryBackend();
		const workspaces = host(backend);
		await make(workspaces, ["good0001", "bad00001", "hang0001", "good0002", "late0001"]);
		// The pass itself: one push is refused, one never ends.
		backend.checkpoint = async (id) => {
			if (id === "bad00001") throw new Error("push refused");
			if (id === "hang0001") await new Promise(() => {});
			return saved();
		};
		const started = Date.now();
		const results = await workspaces.checkpointAll({ concurrency: 2, deadlineMs: 150, perWorkspaceMs: 5_000 });
		assert.ok(Date.now() - started < 1_000, "returns at the deadline, not when the hung push ends");
		const by = Object.fromEntries(results.map((result) => [result.id, result]));
		assert.equal(by.good0001.pushed, true);
		assert.equal(by.good0002.pushed, true);
		assert.equal(by.late0001.pushed, true);
		assert.match(by.bad00001.error, /push refused/);
		assert.equal(by.hang0001.error, "deadline");
		assert.equal(results.length, 5, "every target is accounted for");
	});

	it("a hung push has its own limit, so the workspaces behind it still get their turn", async () => {
		const { backend } = memoryBackend();
		const workspaces = host(backend);
		await make(workspaces, ["hang0001", "good0001"]);
		backend.checkpoint = async (id) => {
			if (id === "hang0001") await new Promise(() => {});
			return saved();
		};
		const results = await workspaces.checkpointAll({ concurrency: 1, deadlineMs: 5_000, perWorkspaceMs: 40 });
		const by = Object.fromEntries(results.map((result) => [result.id, result]));
		assert.match(by.hang0001.error, /timed out/);
		assert.equal(by.good0001.pushed, true);
	});

	it("marks what the deadline never reached as skipped", async () => {
		const { backend } = memoryBackend();
		const workspaces = host(backend);
		await make(workspaces, ids(6));
		backend.checkpoint = async () => {
			await sleep(60);
			return saved();
		};
		const results = await workspaces.checkpointAll({ concurrency: 1, deadlineMs: 100, perWorkspaceMs: 5_000 });
		assert.equal(results.length, 6);
		assert.ok(results.some((result) => result.skipped === "deadline"));
		assert.ok(results.some((result) => result.pushed === true));
	});

	it("still answers [] when no workspace has a target (nothing to save)", async () => {
		const { backend } = memoryBackend();
		const workspaces = host(backend);
		assert.deepEqual(await workspaces.checkpointAll(), []);
	});

	it("saves a 390-workspace host inside the deadline at the default cap", async () => {
		const { backend } = memoryBackend();
		backend.checkpoint = async () => {
			await sleep(2);
			return { stdout: Buffer.from(`commit ${"a".repeat(40)}\npushed\n`), stderr: Buffer.alloc(0), exitCode: 0 };
		};
		const workspaces = host(backend, { capacity: 500 });
		await make(workspaces, ids(390));
		const started = Date.now();
		const results = await workspaces.checkpointAll({ deadlineMs: 10_000 });
		assert.equal(results.filter((result) => result.pushed).length, 390);
		assert.ok(Date.now() - started < 5_000);
	});
});

describe("the drain sequence", () => {
	const fakeServer = () => {
		const events = [];
		return { events, server: { close: () => events.push("server.close") } };
	};

	it("a rebalance recommendation drains early: stop admitting, tell the edge, save everything, and keep serving", async () => {
		const { backend } = memoryBackend();
		const workspaces = host(backend);
		await make(workspaces, ["aaaa1111", "bbbb2222"]);
		const { events, server } = fakeServer();
		const exits = [];
		const drain = createDrain({ server, workspaces, beat: async () => events.push("beat"), exit: (code) => exits.push(code), log: { log() {} } });
		await drain.rebalance('{"noticeTime":"2026-12-07T04:00:00Z"}');
		assert.equal((await workspaces.health()).draining, true);
		assert.deepEqual(events, ["beat"], "the edge hears first, and the server stays open");
		assert.deepEqual(exits, [], "a rebalance never exits: the instance may not be interrupted at all");
		// A second recommendation is ignored.
		await drain.rebalance("{}");
		assert.deepEqual(events, ["beat"]);
	});

	it("the two-minute notice drains, closes the server, saves within the notice's deadline, then exits once", async () => {
		const { backend } = memoryBackend();
		const workspaces = host(backend);
		await make(workspaces, ["aaaa1111", "bbbb2222"]);
		const { events, server } = fakeServer();
		const exits = [];
		const deadlines = [];
		const wrapped = { setDraining: workspaces.setDraining, checkpointAll: async (options) => (deadlines.push(options.deadlineMs), workspaces.checkpointAll(options)) };
		const drain = createDrain({
			server,
			workspaces: wrapped,
			beat: async () => events.push("beat"),
			exit: (code) => exits.push(code),
			now: () => Date.parse("2026-12-07T04:00:00Z"),
			log: { log() {} },
		});
		const notice = '{"action":"terminate","time":"2026-12-07T04:01:00Z"}';
		await Promise.all([drain.terminate("spot", notice), drain.terminate("SIGTERM")]);
		assert.deepEqual(events, ["beat", "server.close"]);
		assert.deepEqual(deadlines, [45_000]);
		assert.deepEqual(exits, [0]);
	});

	it("a notice after a rebalance still saves and exits (the early pass does not count as the final one)", async () => {
		const { backend } = memoryBackend();
		const workspaces = host(backend);
		await make(workspaces, ["aaaa1111"]);
		const { events, server } = fakeServer();
		const exits = [];
		const drain = createDrain({ server, workspaces, beat: async () => events.push("beat"), exit: (code) => exits.push(code), log: { log() {} } });
		await drain.rebalance("{}");
		await drain.terminate("spot", '{"action":"terminate"}');
		assert.deepEqual(exits, [0]);
		assert.ok(events.includes("server.close"));
	});

	it("exits even if the heartbeat or the save throws", async () => {
		const { server } = fakeServer();
		const exits = [];
		const drain = createDrain({
			server,
			workspaces: { setDraining() {}, checkpointAll: async () => { throw new Error("boom"); } },
			beat: async () => { throw new Error("edge down"); },
			exit: (code) => exits.push(code),
			log: { log() {}, warn() {} },
		});
		await drain.terminate("spot", "{}");
		assert.deepEqual(exits, [0]);
	});
});

describe("an agent that restarts after the notice", () => {
	// The unit restarts the agent after any exit (Restart=always); in the seconds before EC2 takes the instance it must not
	// come back up and take work. The drain leaves a marker on tmpfs (gone with the instance); a starting agent honours it.
	it("leaves a marker when it terminates, before it saves", async () => {
		const events = [];
		const drain = createDrain({
			server: { close() {} },
			workspaces: { setDraining() {}, checkpointAll: async () => (events.push("save"), []) },
			beat: async () => {},
			persist: (reason) => events.push(`persist:${reason}`),
			exit: () => events.push("exit"),
			log: { log() {}, warn() {} },
		});
		await drain.terminate("spot interruption", "{}");
		assert.deepEqual(events, ["persist:spot interruption", "save", "exit"]);
	});

	// 2026-12-24: an ordinary service restart left the marker too, so both hosts came back refusing all work, for good.
	for (const signal of ["SIGTERM", "SIGINT"])
		it(`an ordinary restart (${signal}) saves and exits but leaves no marker, so the next agent takes work`, async () => {
			const kept = [];
			const exits = [];
			const reasons = [];
			const drain = createDrain({
				server: { close() {} },
				workspaces: { setDraining: (reason) => reasons.push(reason), checkpointAll: async () => [] },
				persist: (reason) => kept.push(reason),
				exit: (code) => exits.push(code),
				log: { log() {} },
			});
			await drain.terminate(signal);
			assert.deepEqual([kept, exits, reasons], [[], [0], ["restart"]]);
		});

	it("starts draining when the marker is there, and starts normally when it is not", () => {
		const reasons = [];
		const workspaces = { setDraining: (reason) => reasons.push(reason) };
		assert.equal(resumeDrainIfMarked({ workspaces, exists: (path) => path === DRAIN_MARKER && false }), false);
		assert.equal(resumeDrainIfMarked({ workspaces, exists: (path) => path === DRAIN_MARKER }), true);
		assert.deepEqual(reasons, ["restarted after a termination notice"]);
		assert.match(DRAIN_MARKER, /^\/run\//);
	});
});
