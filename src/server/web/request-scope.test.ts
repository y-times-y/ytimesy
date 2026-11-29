import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startAfterResponse } from "../adapters/after-response";
import { timed } from "../services/step-timing";
import type { WebWorkerEnvironment } from "./environment";
import { withWebRequestScope } from "./request-scope";

const { passThrough } = vi.hoisted(() => ({
	passThrough: (...args: unknown[]) =>
		// The callback to run: the last function argument (others are bindings).
		(args.filter((arg) => typeof arg === "function").at(-1) as () => unknown)(),
}));
vi.mock("../adapters/database-scope", () => ({
	withDatabaseScope: passThrough,
}));
vi.mock("../adapters/codex-subscription-transport", () => ({
	withCodexSubscriptionEgress: passThrough,
}));
vi.mock("../adapters/executor-fetch", () => ({
	withExecutorBinding: passThrough,
}));
vi.mock("../edge/model-endpoint", () => ({
	withEdgeModelEndpoints: passThrough,
}));

it("responds before work started for after the response, and holds the request open until it settled", async () => {
	let finish = () => {};
	const after = new Promise<void>((resolve) => {
		finish = resolve;
	});
	let held: Promise<unknown> | undefined;
	const env = {
		HYPERDRIVE: { connectionString: "postgres://local" },
	} as unknown as WebWorkerEnvironment;
	const response = await withWebRequestScope(
		env,
		(work) => {
			held = work;
		},
		async () => {
			expect(startAfterResponse(() => after)).toBe(true);
			return new Response(null, { status: 204 });
		},
	);
	expect(response.status).toBe(204);
	let settled = false;
	void held?.then(() => {
		settled = true;
	});
	await new Promise((resolve) => setTimeout(resolve, 5));
	expect(settled).toBe(false);
	finish();
	await held;
	expect(settled).toBe(true);
});

it("has no after-response scope outside a web request", () => {
	expect(startAfterResponse(async () => {})).toBe(false);
});

describe("a traced request (the test account's capability token)", () => {
	const token = "test-capability-token";
	const env = {
		HYPERDRIVE: { connectionString: "postgres://local" },
	} as unknown as WebWorkerEnvironment;
	const handle = async () => {
		await timed("db:query", () => new Promise((r) => setTimeout(r, 5)));
		await timed("db:query", async () => {});
		await timed("send:auth", async () => {});
		return new Response("ok");
	};
	afterEach(() => vi.unstubAllEnvs());

	it("answers with a Server-Timing header and logs one step-timing line", async () => {
		vi.stubEnv(
			"YTIMESY_TEST_SESSION_TOKEN_SHA256",
			createHash("sha256").update(token).digest("hex"),
		);
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const response = await withWebRequestScope(
			env,
			() => {},
			handle,
			"POST /_serverFn/x",
			token,
		);
		const header = response.headers.get("server-timing") ?? "";
		expect(header).toMatch(/total;dur=\d+/);
		expect(header).toMatch(/db-query;dur=\d+;desc="2 calls"/);
		expect(header).toMatch(/send-auth;dur=\d+/);
		expect(log.mock.calls.some(([tag]) => tag === "step-timing")).toBe(true);
		log.mockRestore();
	});

	it("is not traced without the token, or with a wrong one", async () => {
		vi.stubEnv(
			"YTIMESY_TEST_SESSION_TOKEN_SHA256",
			createHash("sha256").update(token).digest("hex"),
		);
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		for (const presented of [null, "wrong"]) {
			const response = await withWebRequestScope(
				env,
				() => {},
				handle,
				"POST /x",
				presented,
			);
			expect(response.headers.get("server-timing")).toBeNull();
		}
		vi.stubEnv("YTIMESY_TEST_SESSION_TOKEN_SHA256", "");
		const unset = await withWebRequestScope(
			env,
			() => {},
			handle,
			"POST /x",
			token,
		);
		expect(unset.headers.get("server-timing")).toBeNull();
		expect(log.mock.calls.some(([tag]) => tag === "step-timing")).toBe(false);
		log.mockRestore();
	});
});
