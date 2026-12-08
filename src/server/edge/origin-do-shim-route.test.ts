import { describe, expect, it, vi } from "vitest";
import { TurnBoxReplayGuard } from "../../domain/turn-box-grant";
import { artifactsOverShim } from "../node/artifacts-shim";
import { createOriginShimClient } from "../node/do-client";
import {
	ORIGIN_NONCE_HEADER,
	ORIGIN_SIGNATURE_HEADER,
	ORIGIN_TIMESTAMP_HEADER,
	signOriginCall,
} from "../node/origin-signature";
import {
	type OriginDoShimBindings,
	routeOriginDoShim,
} from "./origin-do-shim-route";

const SECRET = "k".repeat(40);
const NOW = 1_800_000_000_000;
const BASE = "https://edge.test";

function setup(
	options: { secret?: string | undefined; unbound?: boolean } = {},
) {
	const secret = "secret" in options ? options.secret : SECRET;
	const chat = {
		startTurn: vi.fn(async () => true),
		noteBoxTurn: vi.fn(async () => undefined),
		claudeRunnerPlacement: vi.fn(() => "runner-1"),
	};
	const environment = { start: vi.fn(async () => undefined) };
	const repo = {
		info: vi.fn(async () => ({ remote: "https://r" })),
		createToken: vi.fn(async () => ({ plaintext: "t" })),
		revokeToken: vi.fn(async () => true),
		log: vi.fn(async () => []),
		readCommit: vi.fn(async () => null),
		readTree: vi.fn(async () => [{ name: "a", hash: "h", type: "blob" }]),
		readBlob: vi.fn(
			async (): Promise<Blob | null> =>
				new Blob(["hi"], { type: "text/plain" }),
		),
		[Symbol.dispose]: vi.fn(),
	};
	const artifacts = {
		create: vi.fn(async () => ({ remote: "https://new" })),
		delete: vi.fn(async () => true),
		get: vi.fn(async () => repo),
	};
	const tick = vi.fn(async () => undefined);
	const sendEmail = vi.fn(async (_message: unknown) => undefined);
	const names: string[] = [];
	const bindings: OriginDoShimBindings = {
		chat: (name) => {
			names.push(name);
			return chat as never;
		},
		environment: (name) => {
			names.push(name);
			return environment;
		},
		artifacts: options.unbound ? undefined : artifacts,
		tick,
		sendEmail,
	};
	const replay = new TurnBoxReplayGuard();
	const handle = (request: Request) =>
		routeOriginDoShim(request, { secret, replay, bindings, now: () => NOW });
	const client = (clientSecret = SECRET) =>
		createOriginShimClient({
			baseUrl: BASE,
			secret: clientSecret,
			now: () => NOW,
			fetch: (input, init) => handle(new Request(input, init)),
		});
	return {
		chat,
		environment,
		repo,
		artifacts,
		tick,
		sendEmail,
		names,
		handle,
		client,
	};
}

async function signed(
	path: string,
	body: string,
	extra: { nonce?: string; at?: number; secret?: string; method?: string } = {},
) {
	const timestamp = String(extra.at ?? NOW);
	const nonce = extra.nonce ?? crypto.randomUUID();
	const signature = await signOriginCall(extra.secret ?? SECRET, {
		timestamp,
		nonce,
		method: "POST",
		path,
		body,
	});
	return new Request(`${BASE}${path}`, {
		method: extra.method ?? "POST",
		headers: {
			[ORIGIN_TIMESTAMP_HEADER]: timestamp,
			[ORIGIN_NONCE_HEADER]: nonce,
			[ORIGIN_SIGNATURE_HEADER]: signature,
		},
		body: extra.method === "GET" ? undefined : body,
	});
}

const T1 = crypto.randomUUID();
const L1 = crypto.randomUUID();
const TICK = "/do/v1/cron/minute/tick";
const tickBody = JSON.stringify({ minute: 1, scheduledTime: 60_000 });

describe("origin Durable Object shim: verification", () => {
	it("is 404 without a long enough secret", async () => {
		const none = setup({ secret: undefined });
		expect((await none.handle(await signed(TICK, tickBody))).status).toBe(404);
		const short = setup({ secret: "short" });
		expect((await short.handle(await signed(TICK, tickBody))).status).toBe(404);
	});

	it("refuses a bad signature, a stale timestamp and a replayed nonce with 401", async () => {
		const s = setup();
		const wrong = await signed(TICK, tickBody, { secret: "x".repeat(40) });
		expect((await s.handle(wrong)).status).toBe(401);
		expect(
			(await s.handle(await signed(TICK, tickBody, { at: NOW - 61_000 })))
				.status,
		).toBe(401);
		expect(
			(await s.handle(await signed(TICK, tickBody, { at: NOW + 61_000 })))
				.status,
		).toBe(401);
		const original = await signed(TICK, tickBody);
		const forged = new Request(original.url, {
			method: "POST",
			headers: original.headers,
			body: JSON.stringify({ minute: 2, scheduledTime: 120_000 }),
		});
		expect((await s.handle(forged)).status).toBe(401);
		const moved = new Request(`${BASE}/do/v1/artifacts/namespace/delete`, {
			method: "POST",
			headers: original.headers,
			body: tickBody,
		});
		expect((await s.handle(moved)).status).toBe(401);
		expect(s.tick).not.toHaveBeenCalled();
		expect(
			(await s.handle(await signed(TICK, tickBody, { nonce: "n1" }))).status,
		).toBe(200);
		const replayed = await s.handle(
			await signed(TICK, tickBody, { nonce: "n1" }),
		);
		expect(replayed.status).toBe(401);
		expect(await replayed.json()).toEqual({ error: "Bad signature." });
		expect(s.tick).toHaveBeenCalledTimes(1);
	});

	it("is 405 for GET and 413 for a huge body", async () => {
		const s = setup();
		expect(
			(await s.handle(await signed(TICK, "", { method: "GET" }))).status,
		).toBe(405);
		const big = "x".repeat(1024 * 1024 + 1);
		expect((await s.handle(await signed(TICK, big))).status).toBe(413);
	});
});

describe("origin Durable Object shim: allow-list", () => {
	it("404s for unknown classes, methods, empty shells and prototype names", async () => {
		const s = setup();
		for (const path of [
			"/do/v1/Nope/x/start",
			"/do/v1/ModelConversation/c1/fetch",
			"/do/v1/ModelConversation/c1/alarm",
			"/do/v1/ModelConversation/c1/constructor",
			"/do/v1/constructor/c1/call",
			"/do/v1/__proto__/c1/x",
			"/do/v1/UserHub/u1/webSocketMessage",
			"/do/v1/YSquaredCrew/p1/alarm",
			"/do/v1/ModelConversation/c1",
			"/do/v1/ModelConversation/c1/startTurn/extra",
			"/do/v1/artifacts/repo/create",
			"/do/v1/cron/other/tick",
		]) {
			const response = await s.handle(await signed(path, "{}"));
			expect(response.status, path).toBe(404);
		}
		expect(s.chat.startTurn).not.toHaveBeenCalled();
		expect(s.tick).not.toHaveBeenCalled();
	});

	it("400s for a body that does not fit", async () => {
		const s = setup();
		const missing = await s.handle(
			await signed(
				"/do/v1/ModelConversation/c1/startTurn",
				JSON.stringify({ scope: {} }),
			),
		);
		expect(missing.status).toBe(400);
		const extra = await s.handle(
			await signed(
				"/do/v1/artifacts/r/readBlob",
				JSON.stringify({ hash: "h", more: 1 }),
			),
		);
		expect(extra.status).toBe(400);
		expect((await s.handle(await signed(TICK, "{nope"))).status).toBe(400);
	});
});

describe("origin Durable Object shim: each route calls its binding (through the merged Node client)", () => {
	it("startTurn, noteBoxTurn and claudeRunnerPlacement reach the chat object by name", async () => {
		const s = setup();
		const client = s.client();
		const scope = { userId: "u1", sessionId: "s1" };
		const name = "u1:s1/with space";
		expect(
			await client.call({
				class: "ModelConversation",
				id: name,
				method: "startTurn",
				body: {
					scope,
					turn: { turnId: T1, leaseId: L1 },
					options: { degraded: true },
				},
			}),
		).toBe(true);
		expect(s.names).toEqual([name]);
		expect(s.chat.startTurn).toHaveBeenCalledWith(
			scope,
			expect.objectContaining({ turnId: T1 }),
			{ degraded: true },
		);
		expect(
			await client.call({
				class: "ModelConversation",
				id: "c",
				method: "noteBoxTurn",
				body: {
					...scope,
					turnId: "t1",
					leaseId: "",
					turnStatus: "completed",
					items: [],
				},
			}),
		).toBeNull();
		expect(s.chat.noteBoxTurn).toHaveBeenCalledOnce();
		expect(
			await client.call({
				class: "ModelConversation",
				id: "c",
				method: "claudeRunnerPlacement",
				body: { candidate: "r1" },
			}),
		).toBe("runner-1");
		expect(s.chat.claudeRunnerPlacement).toHaveBeenCalledWith("r1");
	});

	it("ProjectEnvironment.start reaches the environment object", async () => {
		const s = setup();
		const request = {
			requestId: crypto.randomUUID(),
			workspaceId: crypto.randomUUID(),
			force: false,
			repairModel: null,
		};
		await s.client().call({
			class: "ProjectEnvironment",
			id: request.workspaceId,
			method: "start",
			body: request,
		});
		expect(s.environment.start).toHaveBeenCalledWith(request);
		expect(s.names).toEqual([request.workspaceId]);
	});

	it("cron/minute/tick runs the Worker's scheduled work once", async () => {
		const s = setup();
		await s.client().call({
			class: "cron",
			id: "minute",
			method: "tick",
			body: { minute: 30_000_000, scheduledTime: 30_000_000 * 60_000 },
		});
		expect(s.tick).toHaveBeenCalledExactlyOnceWith({
			minute: 30_000_000,
			scheduledTime: 1_800_000_000_000,
		});
	});

	it("artifacts calls map onto the binding and every repo handle is disposed", async () => {
		const s = setup();
		const artifacts = artifactsOverShim(s.client());
		expect(await artifacts.create("r1", { description: "d" })).toEqual({
			remote: "https://new",
		});
		expect(s.artifacts.create).toHaveBeenCalledWith("r1", { description: "d" });
		expect(await artifacts.delete("r1")).toBe(true);
		expect(s.artifacts.delete).toHaveBeenCalledWith("r1");
		const repo = await artifacts.get("r1");
		expect(await repo.info()).toEqual({ remote: "https://r" });
		await repo.createToken("write", 60);
		expect(s.repo.createToken).toHaveBeenCalledWith("write", 60);
		expect(await repo.revokeToken?.("tok")).toBe(true);
		await repo.log({ ref: "main", limit: 5 });
		expect(s.repo.log).toHaveBeenCalledWith({ ref: "main", limit: 5 });
		expect(await repo.readCommit("c")).toBeNull();
		expect(await repo.readTree("t")).toEqual([
			{ name: "a", hash: "h", type: "blob" },
		]);
		const blob = await repo.readBlob("b");
		expect(await blob?.text()).toBe("hi");
		expect(blob?.type).toBe("text/plain");
		expect(s.repo[Symbol.dispose]).toHaveBeenCalledTimes(7);
	});

	it("a missing blob answers null", async () => {
		const s = setup();
		s.repo.readBlob.mockResolvedValueOnce(null);
		const repo = await artifactsOverShim(s.client()).get("r");
		expect(await repo.readBlob("x")).toBeNull();
	});
});

describe("origin Durable Object shim: errors", () => {
	it("maps a failing binding to 503 with a generic error the client reads", async () => {
		const s = setup();
		s.chat.startTurn.mockRejectedValueOnce(new Error("secret db detail"));
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const failure = await s
			.client()
			.call({
				class: "ModelConversation",
				id: "c",
				method: "startTurn",
				body: {
					scope: { userId: "u", sessionId: "s" },
					turn: { turnId: T1, leaseId: L1 },
				},
			})
			.catch((error: unknown) => error);
		warn.mockRestore();
		expect(failure).toMatchObject({
			name: "OriginShimError",
			status: 503,
			message: "The call failed.",
		});
	});

	it("maps an unbound Artifacts to 503 and a wrong client secret to 401", async () => {
		const s = setup({ unbound: true });
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		await expect(
			artifactsOverShim(s.client()).delete("r"),
		).rejects.toMatchObject({ status: 503 });
		warn.mockRestore();
		await expect(
			s.client("z".repeat(40)).call({
				class: "cron",
				id: "minute",
				method: "tick",
				body: { minute: 1, scheduledTime: 1 },
			}),
		).rejects.toMatchObject({ status: 401 });
	});
});

describe("origin Durable Object shim: email", () => {
	const SEND = "/do/v1/email/auth/send";
	const message = {
		to: "a@example.com",
		subject: "Your code",
		text: "123456",
		html: "<p>123456</p>",
	};

	it("sends one message through the Worker's binding", async () => {
		const s = setup();
		const response = await s.handle(
			await signed(SEND, JSON.stringify(message)),
		);
		expect(response.status).toBe(200);
		expect(s.sendEmail).toHaveBeenCalledWith(message);
	});

	it("takes only the fixed id, a valid address and the listed fields", async () => {
		const s = setup();
		const other = await s.handle(
			await signed("/do/v1/email/other/send", JSON.stringify(message)),
		);
		expect(other.status).toBe(404);
		const bad = await s.handle(
			await signed(SEND, JSON.stringify({ ...message, to: "not-an-address" })),
		);
		expect(bad.status).toBe(400);
		const extra = await s.handle(
			await signed(SEND, JSON.stringify({ ...message, from: "x@y.z" })),
		);
		expect(extra.status).toBe(400);
		expect(s.sendEmail).not.toHaveBeenCalled();
	});

	it("refuses an unsigned or wrongly signed call", async () => {
		const s = setup();
		const wrong = await signed(SEND, JSON.stringify(message), {
			secret: "x".repeat(40),
		});
		expect((await s.handle(wrong)).status).toBe(401);
		expect(s.sendEmail).not.toHaveBeenCalled();
	});
});
