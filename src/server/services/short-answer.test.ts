import { expect, it, vi } from "vitest";
import { shortAnswerCache } from "./short-answer";

it("shares concurrent reads, keeps an answer for the TTL, and never keeps a failure", async () => {
	let clock = 0;
	const cache = shortAnswerCache<number>({ ttlMs: 100, now: () => clock });
	const load = vi.fn(async () => 7);
	const [a, b] = await Promise.all([
		cache.read("k", load),
		cache.read("k", load),
	]);
	expect([a, b, load.mock.calls.length]).toEqual([7, 7, 1]);
	clock = 99;
	await cache.read("k", load);
	expect(load).toHaveBeenCalledTimes(1);
	clock = 100;
	await cache.read("k", load);
	expect(load).toHaveBeenCalledTimes(2);
	const failing = vi
		.fn<() => Promise<number>>()
		.mockRejectedValueOnce(new Error("no"))
		.mockResolvedValue(1);
	await expect(cache.read("f", failing)).rejects.toThrow("no");
	expect(await cache.read("f", failing)).toBe(1);
	cache.forgetAll();
	await cache.read("k", load);
	expect(load).toHaveBeenCalledTimes(3);
});
