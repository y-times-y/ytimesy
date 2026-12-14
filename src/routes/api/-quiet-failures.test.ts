import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	session: vi.fn(),
	record: vi.fn(),
	summarize: vi.fn(),
	releases: vi.fn(),
}));
vi.mock("../../server/auth/auth", () => ({ readSession: mocks.session }));
vi.mock("../../server/config", () => ({
	serverConfig: () => ({ APP_URL: "https://app.example" }),
}));
vi.mock("../../server/adapters/quiet-failures", () => ({
	recordQuietFailures: mocks.record,
	summarizeQuietFailures: mocks.summarize,
	summarizeDesktopReleases: mocks.releases,
}));

import { Route } from "./quiet-failures";

type Handler = (c: { request: Request }) => Promise<Response>;
const handlers = (
	Route.options as never as {
		server: { handlers: { POST: Handler; GET: Handler } };
	}
).server.handlers;

const event = {
	kind: "no-effect",
	control: "model-pick",
	build: "b1",
	client: "web",
	routeKind: "/thread/:x",
};

const post = (body: unknown, headers: Record<string, string> = {}) =>
	handlers.POST({
		request: new Request("https://app.example/api/quiet-failures", {
			method: "POST",
			headers: {
				origin: "https://app.example",
				"content-type": "application/json",
				...headers,
			},
			body: typeof body === "string" ? body : JSON.stringify(body),
		}),
	});

beforeEach(() => {
	mocks.session.mockReset().mockResolvedValue({ user: { id: "user-1" } });
	mocks.record.mockReset().mockResolvedValue("stored");
	mocks.summarize.mockReset().mockResolvedValue([]);
	mocks.releases.mockReset().mockResolvedValue([]);
});
afterEach(() => vi.unstubAllEnvs());

it("stores a signed-in person's events", async () => {
	const response = await post({ events: [event] });
	expect(response.status).toBe(204);
	expect(mocks.record).toHaveBeenCalledWith("user-1", [event]);
});

it("refuses an event outside the schema, too many events, another site, or no session", async () => {
	expect((await post({ events: [{ ...event, title: "x" }] })).status).toBe(400);
	expect((await post({ events: Array(6).fill(event) })).status).toBe(400);
	expect((await post("{")).status).toBe(400);
	expect(
		(await post({ events: [event] }, { origin: "https://evil.example" }))
			.status,
	).toBe(403);
	mocks.session.mockResolvedValue(null);
	expect((await post({ events: [event] })).status).toBe(401);
	expect(mocks.record).not.toHaveBeenCalled();
});

it("over the limit answers 429; a store that fails never fails the person", async () => {
	mocks.record.mockResolvedValue("limited");
	expect((await post({ events: [event] })).status).toBe(429);
	mocks.record.mockRejectedValue(new Error("relation does not exist"));
	vi.spyOn(console, "warn").mockImplementation(() => {});
	expect((await post({ events: [event] })).status).toBe(204);
});

const get = (token?: string, query = "hours=24") =>
	handlers.GET({
		request: new Request(`https://app.example/api/quiet-failures?${query}`, {
			headers: token ? { authorization: `Bearer ${token}` } : {},
		}),
	});

it("the summary needs the summary token and is a 404 without it", async () => {
	expect((await get("anything")).status).toBe(404);
	vi.stubEnv(
		"QUIET_FAILURES_SUMMARY_TOKEN_SHA256",
		createHash("sha256").update("right-token").digest("hex"),
	);
	expect((await get()).status).toBe(404);
	expect((await get("wrong-token")).status).toBe(404);
	mocks.summarize.mockResolvedValue([
		{
			kind: "no-effect",
			control: "send",
			field: null,
			client: "web",
			build: "b1",
			n: 2,
			reporters: 1,
		},
	]);
	const response = await get("right-token");
	expect(response.status).toBe(200);
	expect(await response.json()).toMatchObject({
		hours: 24,
		rows: [{ kind: "no-effect", n: 2 }],
	});
	expect(mocks.summarize).toHaveBeenCalledWith(24);
});

it("the per-release view: the desktop's errors per active user by version, same token", async () => {
	expect((await get("right-token", "view=releases&hours=72")).status).toBe(404);
	vi.stubEnv(
		"QUIET_FAILURES_SUMMARY_TOKEN_SHA256",
		createHash("sha256").update("right-token").digest("hex"),
	);
	expect((await get("wrong-token", "view=releases")).status).toBe(404);
	const releases = [
		{ version: "0.3.0", activeUsers: 4, errors: 2, kinds: { "main-error": 2 } },
	];
	mocks.releases.mockResolvedValue(releases);
	const response = await get("right-token", "view=releases&hours=72");
	expect(response.status).toBe(200);
	expect(await response.json()).toEqual({ hours: 72, releases });
	expect(mocks.releases).toHaveBeenCalledWith(72);
	expect(mocks.summarize).not.toHaveBeenCalled();
});
