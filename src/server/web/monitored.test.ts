import { afterEach, expect, it, vi } from "vitest";
import { captureServerException } from "../adapters/analytics";
import { monitored } from "./monitored";

vi.mock("../adapters/analytics", () => ({ captureServerException: vi.fn() }));

const URL_WITH_QUERY = "https://ytimesy.test/api/github/pull-request?secret=1";

afterEach(() => vi.clearAllMocks());

it("reports a failed answer with its method and path only", async () => {
	const response = await monitored(
		new Request(URL_WITH_QUERY),
		() => new Response(null, { status: 500 }),
	);
	expect(response.status).toBe(500);
	expect(captureServerException).toHaveBeenCalledExactlyOnceWith(
		new Error("HTTP 500 from GET route"),
		{
			source: "web",
			properties: {
				method: "GET",
				path: "/api/github/pull-request",
				status: 500,
			},
		},
	);
});

it("reports a thrown error and passes it on", async () => {
	const failure = new Error("broken");
	await expect(
		monitored(new Request(URL_WITH_QUERY), () => Promise.reject(failure)),
	).rejects.toBe(failure);
	expect(captureServerException).toHaveBeenCalledOnce();
});

// 2026-12-28: 181 of the last three days' server errors were requests whose
// tab had closed, which buried the real ones.
it("does not report a request its sender gave up on", async () => {
	const sender = new AbortController();
	const request = new Request(URL_WITH_QUERY, { signal: sender.signal });
	await monitored(request, () => {
		sender.abort();
		return new Response(null, { status: 500 });
	});
	await expect(
		monitored(request, () => Promise.reject(sender.signal.reason)),
	).rejects.toBe(sender.signal.reason);
	expect(captureServerException).not.toHaveBeenCalled();
});

it("still reports a different error on a request its sender gave up on", async () => {
	const sender = new AbortController();
	sender.abort();
	const request = new Request(URL_WITH_QUERY, { signal: sender.signal });
	await expect(
		monitored(request, () => Promise.reject(new TypeError("bug"))),
	).rejects.toThrow("bug");
	expect(captureServerException).toHaveBeenCalledOnce();
});
