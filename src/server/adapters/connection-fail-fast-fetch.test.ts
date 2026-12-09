import { APICallError } from "ai";
import { describe, expect, it, vi } from "vitest";
import { apiModelFailureMessage } from "#/domain/api-turn-failure";
import { ModelConnectionFailure } from "#/domain/model-connection-failure";
import { connectionFailFastFetch } from "./connection-fail-fast-fetch";

function refused(code = "ECONNREFUSED") {
	return new TypeError("fetch failed", {
		cause: Object.assign(new Error(`connect ${code} 127.0.0.1:1`), { code }),
	});
}

const noWait = async () => undefined;

describe("connection failures fail fast", () => {
	it("repeats a refused connection twice, then ends with the plain failure", async () => {
		const upstream = vi.fn(async () => {
			throw refused();
		});
		const waits: number[] = [];
		const call = connectionFailFastFetch(upstream as never, {
			wait: async (ms) => void waits.push(ms),
		});
		await expect(call("http://127.0.0.1:1/v1/messages")).rejects.toBeInstanceOf(
			ModelConnectionFailure,
		);
		expect(upstream).toHaveBeenCalledTimes(3);
		expect(waits.reduce((sum, ms) => sum + ms, 0)).toBeLessThanOrEqual(3_000);
	});

	it("answers a connection that comes back on the repeat", async () => {
		const upstream = vi
			.fn()
			.mockRejectedValueOnce(refused("ENOTFOUND"))
			.mockResolvedValueOnce(new Response("ok"));
		const call = connectionFailFastFetch(upstream as never, { wait: noWait });
		expect(await (await call("http://x/v1")).text()).toBe("ok");
		expect(upstream).toHaveBeenCalledTimes(2);
	});

	it("never carries the network cause, so the SDK does not retry it for 30 s", async () => {
		const call = connectionFailFastFetch(
			(async () => {
				throw refused("ECONNRESET");
			}) as never,
			{ wait: noWait },
		);
		const error = await call("http://x/v1").catch((e: unknown) => e);
		expect(error).toBeInstanceOf(ModelConnectionFailure);
		expect(APICallError.isInstance(error)).toBe(false);
		expect((error as Error).cause).toBeUndefined();
		expect((error as { code?: unknown }).code).toBeUndefined();
	});

	it("does not touch HTTP answers (429 and 5xx keep the SDK's longer backoff)", async () => {
		const upstream = vi.fn(async () => new Response("busy", { status: 529 }));
		const call = connectionFailFastFetch(upstream as never, { wait: noWait });
		expect((await call("http://x/v1")).status).toBe(529);
		expect(upstream).toHaveBeenCalledTimes(1);
	});

	it("does not touch other errors or an aborted request", async () => {
		const boom = new Error("boom");
		await expect(
			connectionFailFastFetch(
				(async () => {
					throw boom;
				}) as never,
				{ wait: noWait },
			)("http://x/v1"),
		).rejects.toBe(boom);
		const controller = new AbortController();
		controller.abort(new Error("stopped"));
		const aborted = refused();
		const upstream = vi.fn(async () => {
			throw aborted;
		});
		await expect(
			connectionFailFastFetch(upstream as never, { wait: noWait })(
				"http://x/v1",
				{ signal: controller.signal },
			),
		).rejects.toBe(aborted);
		expect(upstream).toHaveBeenCalledTimes(1);
	});

	it("does not repeat a connect timeout (it already waited)", async () => {
		const upstream = vi.fn(async () => {
			throw refused("UND_ERR_CONNECT_TIMEOUT");
		});
		const call = connectionFailFastFetch(upstream as never, { wait: noWait });
		await expect(call("http://x/v1")).rejects.toBeInstanceOf(
			ModelConnectionFailure,
		);
		expect(upstream).toHaveBeenCalledTimes(1);
	});

	it("words the failure plainly", () => {
		expect(apiModelFailureMessage(new ModelConnectionFailure())).toBe(
			"Couldn't reach your model provider. Check your connection, then retry.",
		);
	});
});
