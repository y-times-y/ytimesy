import { describe, expect, it, vi } from "vitest";
import { fakeEdge } from "../edge/turn-box-fake-edge";
import { routeTurnBoxEdge } from "../edge/turn-box-routes";
import { TurnBoxEdgeClient } from "./turn-box-client";
import {
	connectPhaseFailure,
	EdgeEndpoints,
	parseEdgeUrls,
} from "./turn-box-endpoints";

const ORIGIN = "http://10.0.0.5:8787";
const PUBLIC = "https://edge.test";

const refused = () =>
	Object.assign(new TypeError("fetch failed"), {
		cause: Object.assign(new Error("connect"), { code: "ECONNREFUSED" }),
	});

function clock() {
	const state = { now: 1_000_000 };
	return state;
}

describe("EdgeEndpoints", () => {
	it("orders origin first, public last, and cools a failed address with a growing backoff", () => {
		const time = clock();
		const endpoints = new EdgeEndpoints([ORIGIN], PUBLIC, {
			now: () => time.now,
			random: () => 0.5,
			baseBackoffMs: 1_000,
			maxBackoffMs: 4_000,
		});
		expect(endpoints.candidates()).toEqual([ORIGIN, PUBLIC]);
		endpoints.failed(ORIGIN);
		expect(endpoints.candidates()).toEqual([PUBLIC, ORIGIN]);
		time.now += 1_001;
		expect(endpoints.candidates()).toEqual([ORIGIN, PUBLIC]);
		endpoints.failed(ORIGIN);
		time.now += 1_500;
		expect(endpoints.preferred()).toBe(PUBLIC);
		time.now += 600;
		expect(endpoints.preferred()).toBe(ORIGIN);
		endpoints.succeeded(ORIGIN);
		endpoints.failed(ORIGIN);
		time.now += 1_001;
		expect(endpoints.preferred()).toBe(ORIGIN);
	});

	it("adopts the edge's list, drops a gone address, and an empty list means the Worker alone", () => {
		const endpoints = new EdgeEndpoints([ORIGIN], PUBLIC);
		endpoints.adopt(["http://10.0.0.9:8787", "not a url", "ftp://x"]);
		expect(endpoints.list()).toEqual(["http://10.0.0.9:8787", PUBLIC]);
		endpoints.adopt([]);
		expect(endpoints.list()).toEqual([PUBLIC]);
	});

	it("tells connect-phase failures from ones that may have reached a handler", () => {
		expect(connectPhaseFailure(refused())).toBe(true);
		expect(connectPhaseFailure(new Error("socket hang up"))).toBe(false);
		expect(parseEdgeUrls("http://a:1, https://b/x ,junk")).toEqual([
			"http://a:1",
			"https://b",
		]);
	});

	it("fails over a call that never reached the origin, and on a gateway 502", async () => {
		const seen: string[] = [];
		const endpoints = new EdgeEndpoints([ORIGIN], PUBLIC);
		const send = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			seen.push(new URL(url).origin);
			if (url.startsWith(ORIGIN)) throw refused();
			return new Response("ok");
		}) as unknown as typeof fetch;
		const fetchOver = endpoints.wrap(send);
		expect(await (await fetchOver(`${ORIGIN}/box/v1/renew`)).text()).toBe("ok");
		expect(seen).toEqual([ORIGIN, PUBLIC]);
		// Cooling: the next call goes straight to the Worker.
		seen.length = 0;
		await fetchOver(`${ORIGIN}/box/v1/renew`);
		expect(seen).toEqual([PUBLIC]);

		const other = new EdgeEndpoints([ORIGIN], PUBLIC);
		const bad = vi.fn(async (input: RequestInfo | URL) =>
			String(input).startsWith(ORIGIN)
				? new Response(null, { status: 502 })
				: new Response("ok"),
		) as unknown as typeof fetch;
		expect((await other.wrap(bad)(`${ORIGIN}/x`)).status).toBe(200);
	});

	it("never repeats a call that may have reached a handler, but sends the next one elsewhere", async () => {
		const endpoints = new EdgeEndpoints([ORIGIN], PUBLIC);
		const seen: string[] = [];
		let cut = true;
		const send = (async (input: RequestInfo | URL) => {
			seen.push(new URL(String(input)).origin);
			if (cut && String(input).startsWith(ORIGIN)) {
				cut = false;
				throw new Error("socket hang up");
			}
			return new Response("ok");
		}) as typeof fetch;
		const fetchOver = endpoints.wrap(send);
		await expect(fetchOver(`${ORIGIN}/box/v1/claim`)).rejects.toThrow(
			"socket hang up",
		);
		expect(seen).toEqual([ORIGIN]);
		await fetchOver(`${ORIGIN}/box/v1/claim`);
		expect(seen).toEqual([ORIGIN, PUBLIC]);
	});
});

async function boxWith(options: {
	originUp: () => boolean;
	originUrls?: string[];
	origins?: () => string[];
}) {
	const edge = await fakeEdge();
	if (options.origins)
		(edge.deps as { origins?: () => string[] }).origins = options.origins;
	edge.queue.push({ ...edge.row });
	const hits: string[] = [];
	const fetchRouter = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		hits.push(url.origin);
		if (url.origin !== PUBLIC && !options.originUp()) throw refused();
		// Both addresses are the same edge (same keys, same turn table).
		return edge.fetchEdge(`${PUBLIC}${url.pathname}${url.search}`, init);
	}) as typeof fetch;
	const socketsOpened: string[] = [];
	const client = new TurnBoxEdgeClient({
		edgeUrl: PUBLIC,
		originUrls: options.originUrls ?? [ORIGIN],
		identity: edge.identity,
		fetch: fetchRouter,
		now: () => edge.state.now,
		socket: async (url) => {
			const origin = new URL(url).origin;
			socketsOpened.push(origin);
			if (origin !== PUBLIC && !options.originUp()) throw refused();
			if (origin === PUBLIC) throw new Error("no socket on the Worker here");
			const messages: ((data: string) => void)[] = [];
			return {
				send: () => undefined,
				close: () => undefined,
				onMessage: (handler: (data: string) => void) => messages.push(handler),
				onClose: () => undefined,
			};
		},
	});
	return { edge, client, hits, socketsOpened };
}

describe("a box with an origin address and the Worker as fallback", () => {
	it("goes to the origin while it is up, falls back to the Worker when it is down, and comes back", async () => {
		let up = true;
		const { client, hits } = await boxWith({ originUp: () => up });
		expect(await client.register({ capacity: 1, running: 0 })).toBe(true);
		expect(hits.at(-1)).toBe(ORIGIN);
		up = false;
		hits.length = 0;
		expect(await client.register({ capacity: 1, running: 0 })).toBe(true);
		expect(hits).toEqual([ORIGIN, PUBLIC]);
		// During the backoff the origin is not tried again.
		hits.length = 0;
		await client.register({ capacity: 1, running: 0 });
		expect(hits).toEqual([PUBLIC]);
		// After it, and once it is up, calls return to the origin.
		up = true;
		client.endpoints.succeeded(ORIGIN);
		hits.length = 0;
		await client.register({ capacity: 1, running: 0 });
		expect(hits).toEqual([ORIGIN]);
	});

	it("opens a turn's socket on the next address when the first does not open, and uses HTTP when none does", async () => {
		const { client, edge, socketsOpened } = await boxWith({
			originUp: () => false,
		});
		const session = await client.claim();
		if (!session) throw new Error("no turn claimed");
		expect(await session.openSocket()).toBe(false);
		// The claim found the origin down, so it cools: the Worker is tried first, then the origin.
		expect(socketsOpened.sort()).toEqual([ORIGIN, PUBLIC].sort());
		// The turn still runs over HTTP on the Worker.
		expect(await session.renew()).toBe("renewed");
		expect(edge.calls).toContain("renew");

		const up = await boxWith({ originUp: () => true });
		const turn = await up.client.claim();
		if (!turn) throw new Error("no turn claimed");
		expect(await turn.openSocket()).toBe(true);
		expect(up.socketsOpened).toEqual([ORIGIN]);
	});

	it("takes the origin list the edge hands out at register, and returns to the Worker when it is emptied", async () => {
		let handed = ["http://10.0.0.7:8787"];
		const { client, hits } = await boxWith({
			originUp: () => true,
			originUrls: [],
			origins: () => handed,
		});
		// No origin configured on the box: the first call goes to the Worker.
		await client.register({ capacity: 1, running: 0 });
		expect(hits).toEqual([PUBLIC]);
		expect(client.endpoints.list()).toEqual(["http://10.0.0.7:8787", PUBLIC]);
		hits.length = 0;
		await client.register({ capacity: 1, running: 0 });
		expect(hits).toEqual(["http://10.0.0.7:8787"]);
		// A stale address is replaced at the next heartbeat; an empty list is the kill switch.
		handed = [];
		await client.register({ capacity: 1, running: 0 });
		expect(client.endpoints.list()).toEqual([PUBLIC]);
		hits.length = 0;
		await client.register({ capacity: 1, running: 0 });
		expect(hits).toEqual([PUBLIC]);
	});
});

describe("the edge hands out origin addresses at register", () => {
	it("answers with the configured list, and with an empty one to switch boxes back", async () => {
		const edge = await fakeEdge();
		const register = async () => {
			const response = await routeTurnBoxEdge(
				new Request(`${PUBLIC}/box/v1/register`, {
					method: "POST",
					headers: {
						authorization: `Bearer ${edge.identity}`,
						"content-type": "application/json",
					},
					body: JSON.stringify({ capacity: 1, running: 0 }),
				}),
				edge.deps,
			);
			return (await response.json()) as { origins?: string[] };
		};
		expect((await register()).origins).toBeUndefined();
		(edge.deps as { origins?: () => string[] }).origins = () => [ORIGIN];
		expect((await register()).origins).toEqual([ORIGIN]);
		(edge.deps as { origins?: () => string[] }).origins = () => [];
		expect((await register()).origins).toEqual([]);
	});
});
