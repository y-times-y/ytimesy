import { expect, it, vi } from "vitest";
import { BUILD_ID_HEADER } from "#/lib/build-id";
import { HttpRequestError } from "../projects/api";
import { serverFnFetch } from "./server-fn-fetch";

const answer = (status: number, body: string, raw: boolean) => async () =>
	new Response(body, {
		status,
		headers: raw ? { "x-tss-raw": "true" } : { "content-type": "text/plain" },
	});

it("throws a server function's raw failure (a signed-out 401) instead of returning it as the result", async () => {
	const failure = await serverFnFetch(
		"/_serverFn/x",
		undefined,
		answer(401, "Sign in required", true),
	).catch((error: unknown) => error);
	expect(failure).toBeInstanceOf(HttpRequestError);
	expect((failure as HttpRequestError).status).toBe(401);
	expect((failure as Error).message).toBe("Sign in required");
});

it("passes successes and non-raw answers through untouched", async () => {
	const ok = await serverFnFetch("/x", undefined, answer(200, "fine", true));
	expect(ok.status).toBe(200);
	// Serialized errors are the framework's own to decode.
	const serialized = await serverFnFetch(
		"/x",
		undefined,
		answer(500, "{}", false),
	);
	expect(serialized.status).toBe(500);
});

it("tells the page when the server runs another build than this tab (an old tab after a deploy)", async () => {
	const onNewBuild = vi.fn();
	const reply = async () =>
		new Response("ok", { headers: { [BUILD_ID_HEADER]: "newer-build" } });
	await serverFnFetch("/x", undefined, reply, {
		build: "this-build",
		onNewBuild,
	});
	expect(onNewBuild).toHaveBeenCalledTimes(1);
});

it("stays quiet when the builds match, the header is missing, or this is a dev server", async () => {
	const onNewBuild = vi.fn();
	const same = async () =>
		new Response("ok", { headers: { [BUILD_ID_HEADER]: "b" } });
	const none = async () => new Response("ok");
	await serverFnFetch("/x", undefined, same, { build: "b", onNewBuild });
	await serverFnFetch("/x", undefined, none, { build: "b", onNewBuild });
	await serverFnFetch("/x", undefined, same, {
		build: "development",
		onNewBuild,
	});
	expect(onNewBuild).not.toHaveBeenCalled();
});

it("retries a read once after a network failure or a 503, never a write and never twice", async () => {
	const calls: string[] = [];
	const flaky =
		(statuses: (number | "network")[]) =>
		async (_i: unknown, init?: RequestInit) => {
			calls.push(init?.method ?? "GET");
			const next = statuses.shift();
			if (next === "network") throw new TypeError("Failed to fetch");
			return new Response("x", { status: next ?? 200 });
		};
	const wait = async () => {};
	const options = { build: "b", onNewBuild: () => {}, wait };
	const read = await serverFnFetch(
		"/x",
		{ method: "GET" },
		flaky(["network", 200]),
		options,
	);
	expect(read.status).toBe(200);
	expect(calls).toEqual(["GET", "GET"]);
	calls.length = 0;
	const twice = await serverFnFetch(
		"/x",
		{ method: "GET" },
		flaky([503, 503, 200]),
		options,
	);
	expect(twice.status).toBe(503);
	expect(calls).toHaveLength(2);
	calls.length = 0;
	await expect(
		serverFnFetch("/x", { method: "POST" }, flaky(["network", 200]), options),
	).rejects.toThrow("Failed to fetch");
	expect(calls).toEqual(["POST"]);
});
