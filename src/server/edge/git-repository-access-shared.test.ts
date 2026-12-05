import { expect, it, vi } from "vitest";
import { repositoryAccessCache } from "../adapters/github/repository-access-cache";
import {
	gitRepositoryAccess,
	type SharedAccessCache,
} from "./git-repository-access";

const read = {
	access: "read" as const,
	userId: "u1",
	installationId: 7,
	repositoryId: 42,
};

/** A stand-in for caches.default: honors max-age against a fake clock. */
function fakeSharedCache(clock: { now: number }) {
	const stored = new Map<string, { body: string; expiresAt: number }>();
	const cache: SharedAccessCache = {
		async match(request) {
			const hit = stored.get(request.url);
			if (!hit || hit.expiresAt <= clock.now) return undefined;
			return new Response(hit.body);
		},
		async put(request, response) {
			const maxAge = Number(
				/max-age=(\d+)/.exec(response.headers.get("cache-control") ?? "")?.[1],
			);
			stored.set(request.url, {
				body: await response.text(),
				expiresAt: clock.now + maxAge * 1000,
			});
		},
	};
	return { cache, stored };
}

// Each call uses a new in-memory cache: a different isolate with the same shared cache.
const isolate = () => repositoryAccessCache<{ id: number }>();

it("a second isolate reuses the grant the first one stored", async () => {
	const { cache } = fakeSharedCache({ now: 0 });
	const check = vi.fn(async () => ({ id: 42 }));
	expect(await gitRepositoryAccess(read, check, isolate(), cache)).toEqual({
		id: 42,
	});
	expect(await gitRepositoryAccess(read, check, isolate(), cache)).toEqual({
		id: 42,
	});
	expect(check).toHaveBeenCalledTimes(1);
});

it("asks again after the shared entry expires", async () => {
	const clock = { now: 0 };
	const { cache } = fakeSharedCache(clock);
	const check = vi.fn(async () => ({ id: 42 }));
	await gitRepositoryAccess(read, check, isolate(), cache);
	clock.now = 59_000;
	await gitRepositoryAccess(read, check, isolate(), cache);
	expect(check).toHaveBeenCalledTimes(1);
	clock.now = 61_000;
	await gitRepositoryAccess(read, check, isolate(), cache);
	expect(check).toHaveBeenCalledTimes(2);
});

it("stores the grant for a minute under a hashed key with no user or repository in it", async () => {
	const { cache, stored } = fakeSharedCache({ now: 0 });
	const put = vi.spyOn(cache, "put");
	await gitRepositoryAccess(read, async () => ({ id: 42 }), isolate(), cache);
	const request = put.mock.calls[0][0];
	const response = put.mock.calls[0][1];
	expect(request.url).toMatch(/^https:\/\/[a-z.-]+\/[a-f0-9]{64}$/);
	expect(request.url).not.toContain("u1");
	expect(response.headers.get("cache-control")).toBe("max-age=60");
	expect(stored.size).toBe(1);
});

it("keeps users, installations and repositories apart in the shared cache", async () => {
	const { cache } = fakeSharedCache({ now: 0 });
	const check = vi.fn(async () => ({ id: 1 }));
	await gitRepositoryAccess(read, check, isolate(), cache);
	await gitRepositoryAccess({ ...read, userId: "u2" }, check, isolate(), cache);
	await gitRepositoryAccess(
		{ ...read, installationId: 8 },
		check,
		isolate(),
		cache,
	);
	await gitRepositoryAccess(
		{ ...read, repositoryId: 43 },
		check,
		isolate(),
		cache,
	);
	expect(check).toHaveBeenCalledTimes(4);
});

it("never stores a refusal", async () => {
	const { cache, stored } = fakeSharedCache({ now: 0 });
	const check = vi
		.fn<() => Promise<{ id: number }>>()
		.mockRejectedValueOnce(new Error("denied"))
		.mockResolvedValue({ id: 42 });
	await expect(
		gitRepositoryAccess(read, check, isolate(), cache),
	).rejects.toThrow("denied");
	expect(stored.size).toBe(0);
	await expect(
		gitRepositoryAccess(read, check, isolate(), cache),
	).resolves.toEqual({ id: 42 });
	expect(check).toHaveBeenCalledTimes(2);
});

it("never reads or stores a push", async () => {
	const { cache, stored } = fakeSharedCache({ now: 0 });
	const check = vi.fn(async () => ({ id: 42 }));
	const write = { ...read, access: "write" as const };
	await gitRepositoryAccess(write, check, isolate(), cache);
	await gitRepositoryAccess(write, check, isolate(), cache);
	expect(check).toHaveBeenCalledTimes(2);
	expect(stored.size).toBe(0);
});

it("shares one check between concurrent requests in one isolate", async () => {
	const { cache } = fakeSharedCache({ now: 0 });
	const local = isolate();
	const check = vi.fn(async () => ({ id: 42 }));
	await Promise.all(
		Array.from({ length: 20 }, () =>
			gitRepositoryAccess(read, check, local, cache),
		),
	);
	expect(check).toHaveBeenCalledTimes(1);
});

it("falls back to asking GitHub when the shared cache throws", async () => {
	const broken: SharedAccessCache = {
		match: async () => {
			throw new Error("cache down");
		},
		put: async () => {
			throw new Error("cache down");
		},
	};
	const check = vi.fn(async () => ({ id: 42 }));
	await expect(
		gitRepositoryAccess(read, check, isolate(), broken),
	).resolves.toEqual({ id: 42 });
});

it("works with no shared cache (the Node origin)", async () => {
	const check = vi.fn(async () => ({ id: 42 }));
	const local = isolate();
	await gitRepositoryAccess(read, check, local, null);
	await gitRepositoryAccess(read, check, local, null);
	expect(check).toHaveBeenCalledTimes(1);
});
