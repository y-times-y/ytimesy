import { expect, it, vi } from "vitest";
import { fetchVersionPolicy } from "./version-policy";

const answer = (body: unknown, status = 200) =>
	vi.fn(async () => new Response(JSON.stringify(body), { status }));

it("reads the minimum and the latest of each channel from /api/version", async () => {
	const fetcher = answer({
		build: "abc",
		minDesktopVersion: "0.2.0",
		latestStable: "0.2.1",
		latestBeta: "0.3.0-beta.1",
	});
	await expect(
		fetchVersionPolicy({
			fetch: fetcher as never,
			origin: "https://ytimesy.com/",
		}),
	).resolves.toEqual({
		minDesktopVersion: "0.2.0",
		latestStable: "0.2.1",
		latestBeta: "0.3.0-beta.1",
	});
	expect((fetcher.mock.calls as unknown[][])[0]?.[0]).toBe(
		"https://ytimesy.com/api/version",
	);
});

it("an older server that only names its build means no minimum", async () => {
	await expect(
		fetchVersionPolicy({
			fetch: answer({ build: "abc" }) as never,
			origin: "https://ytimesy.com",
		}),
	).resolves.toEqual({
		minDesktopVersion: null,
		latestStable: null,
		latestBeta: null,
	});
});

it("fails open: an error status, a network failure or nonsense is null", async () => {
	for (const fetcher of [
		answer({}, 500),
		vi.fn(async () => {
			throw new Error("offline");
		}),
		vi.fn(async () => new Response("<html>", { status: 200 })),
	])
		await expect(
			fetchVersionPolicy({
				fetch: fetcher as never,
				origin: "https://ytimesy.com",
			}),
		).resolves.toBeNull();
});
