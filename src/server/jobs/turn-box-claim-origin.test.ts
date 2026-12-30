import { describe, expect, it } from "vitest";
import { TURN_BOX_PATHS } from "#/domain/turn-box-protocol";
import { fakeEdge } from "../edge/turn-box-fake-edge";
import { routeTurnBoxEdge } from "../edge/turn-box-routes";
import {
	serveTurnBoxLinkSocket,
	type TurnBoxWorkerSocket,
} from "../edge/turn-box-socket";
import { type BoxSocketFactory, TurnBoxEdgeClient } from "./turn-box-client";

const AWS = "https://aws.test";
const PUBLIC = "https://edge.test";

/**
 * Two addresses of one edge, with the box's own socket on either. `handed` is
 * what the edge names for claims; `awsStatus` makes the AWS side refuse.
 */
async function rig() {
	const edge = await fakeEdge();
	const state = {
		handed: [] as string[],
		awsStatus: null as number | null,
		held: null as null | Promise<void>,
		log: [] as string[],
		sockets: new Map<string, () => void>(),
	};
	Object.assign(edge.deps, { claimOrigins: () => state.handed });
	const serve = async (origin: string, request: Request, how: string) => {
		const path = new URL(request.url).pathname;
		state.log.push(`${origin === AWS ? "aws" : "public"} ${how} ${path}`);
		if (origin === AWS && state.awsStatus)
			return new Response(null, { status: state.awsStatus });
		if (path === TURN_BOX_PATHS.claim && how === "socket") await state.held;
		return routeTurnBoxEdge(request, edge.deps);
	};
	const socket: BoxSocketFactory = async (url) => {
		const origin = new URL(url).origin;
		const messages: ((data: string) => void)[] = [];
		const closes: (() => void)[] = [];
		const listeners: Record<string, ((event: { data: unknown }) => void)[]> =
			{};
		let open = true;
		const close = () => {
			if (!open) return;
			open = false;
			state.sockets.delete(origin);
			for (const run of listeners.close ?? []) run({ data: null });
			for (const run of closes) run();
		};
		const server: TurnBoxWorkerSocket = {
			accept: () => undefined,
			send: (message) =>
				queueMicrotask(() => {
					if (open) for (const run of messages) run(message);
				}),
			close,
			addEventListener: ((
				type: string,
				listener: (event: { data: unknown }) => void,
			) => {
				listeners[type] = [...(listeners[type] ?? []), listener];
			}) as TurnBoxWorkerSocket["addEventListener"],
		};
		serveTurnBoxLinkSocket(
			server,
			{
				allowed: () => true,
				authorize: async () => true,
				handle: (request) => serve(origin, request, "socket"),
			},
			async () => undefined,
		);
		state.sockets.set(origin, close);
		return {
			send: (text: string) =>
				queueMicrotask(() => {
					if (open)
						for (const run of listeners.message ?? []) run({ data: text });
				}),
			close,
			onMessage: (run: (data: string) => void) => messages.push(run),
			onClose: (run: () => void) => closes.push(run),
		};
	};
	const client = new TurnBoxEdgeClient({
		edgeUrl: PUBLIC,
		identity: edge.identity,
		now: () => edge.state.now,
		link: true,
		socket,
		fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
			const request = new Request(input, init);
			return serve(new URL(request.url).origin, request, "http");
		}) as typeof fetch,
	});
	const last = () => state.log.at(-1);
	const beat = () => client.register({ capacity: 1, running: 0 });
	return { edge, state, client, last, beat };
}

const claim = TURN_BOX_PATHS.claim;
const register = TURN_BOX_PATHS.register;

describe("a box whose claims go to their own address", () => {
	it("claims there, and keeps its heartbeats and its turns on the Worker", async () => {
		const { edge, state, client, last, beat } = await rig();
		state.handed = [AWS];
		await beat();
		edge.queue.push({ ...edge.row });
		const session = await client.claim();
		expect(last()).toBe(`aws socket ${claim}`);
		expect(await session?.renew()).toBe("renewed");
		expect(state.log.at(-1)).toMatch(/^public /);
		await beat();
		expect(last()).toBe(`public http ${register}`);
		expect(client.endpoints.list()).toEqual([PUBLIC]);
	});

	it("goes back to the Worker by itself when the address refuses, and returns once it answers", async () => {
		const { state, client, last, beat } = await rig();
		state.handed = [AWS];
		await beat();
		state.awsStatus = 503;
		await expect(client.claim()).rejects.toThrow("503");
		state.awsStatus = null;
		expect(await client.claim()).toBeNull();
		expect(last()).toBe(`public socket ${claim}`);
		// The first pause is about a second.
		await new Promise((resolve) => setTimeout(resolve, 1_300));
		expect(await client.claim()).toBeNull();
		expect(last()).toBe(`aws socket ${claim}`);
	});

	it("goes on over the Worker when the socket is cut", async () => {
		const { state, client, last, beat } = await rig();
		state.handed = [AWS];
		await beat();
		await client.claim();
		state.sockets.get(AWS)?.();
		expect(await client.claim()).toBeNull();
		expect(last()).toBe(`public http ${claim}`);
	});

	it("is sent back by an empty list, without cutting a claim that is waiting", async () => {
		const { state, client, last, beat } = await rig();
		state.handed = [AWS];
		await beat();
		let release = () => {};
		state.held = new Promise((resolve) => {
			release = resolve;
		});
		const waiting = client.claim();
		await new Promise((resolve) => setTimeout(resolve, 20));
		state.handed = [];
		await beat();
		release();
		state.held = null;
		expect(await waiting).toBeNull();
		await client.claim();
		expect(last()).toBe(`public socket ${claim}`);
	});
});

it("a turn taken for a box that has gone is given back at once", async () => {
	const edge = await fakeEdge();
	const gone = new AbortController();
	edge.queue.push({ ...edge.row });
	const take = edge.deps.ops.claim;
	Object.assign(edge.deps.ops, {
		claim: async (limit?: number) => {
			const turn = await take(limit);
			gone.abort();
			return turn;
		},
	});
	const response = await routeTurnBoxEdge(
		new Request(`${PUBLIC}${claim}`, {
			method: "POST",
			signal: gone.signal,
			headers: {
				authorization: `Bearer ${edge.identity}`,
				"content-type": "application/json",
				"x-ytimesy-nonce": "0123456789abcdef",
				"x-ytimesy-ts": String(edge.state.now),
			},
			body: "{}",
		}),
		edge.deps,
	);
	expect(response.status).toBe(204);
	expect(edge.calls).toContain("release");
	expect(edge.calls).not.toContain("noteStarted");
});
