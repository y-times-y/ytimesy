import { expect, it, vi } from "vitest";
import {
	createSharedGithubReads,
	type SharedReadStore,
} from "./shared-read-cache";

/** A stand-in for caches.default: honors max-age against a fake clock. */
function fakeStore(clock: { now: number }) {
	const stored = new Map<string, { body: string; expiresAt: number }>();
	const store: SharedReadStore = {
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
	return { store, stored };
}

const opts = (key: (string | number)[] = ["u1", 7, 42], ttlSeconds = 60) => ({
	namespace: "default-branch",
	key,
	ttlSeconds,
});

it("a second call inside the window reuses the first answer (memory only)", async () => {
	const clock = { now: 0 };
	const reads = createSharedGithubReads({ now: () => clock.now, shared: null });
	const load = vi.fn(async () => "main");
	expect(await reads.read(opts(), load)).toBe("main");
	clock.now = 59_000;
	expect(await reads.read(opts(), load)).toBe("main");
	expect(load).toHaveBeenCalledTimes(1);
});

it("asks again once the window has passed", async () => {
	const clock = { now: 0 };
	const reads = createSharedGithubReads({ now: () => clock.now, shared: null });
	const load = vi.fn(async () => "main");
	await reads.read(opts(), load);
	clock.now = 60_001;
	await reads.read(opts(), load);
	expect(load).toHaveBeenCalledTimes(2);
});

it("uses the ttl of the call, 20 s for a branch tip", async () => {
	const clock = { now: 0 };
	const reads = createSharedGithubReads({ now: () => clock.now, shared: null });
	const load = vi.fn(async () => "sha");
	await reads.read(opts(["a"], 20), load);
	clock.now = 20_001;
	await reads.read(opts(["a"], 20), load);
	expect(load).toHaveBeenCalledTimes(2);
});

it("concurrent callers share one call", async () => {
	const reads = createSharedGithubReads({ shared: null });
	const load = vi.fn(async () => "main");
	await Promise.all([reads.read(opts(), load), reads.read(opts(), load)]);
	expect(load).toHaveBeenCalledTimes(1);
});

it("never keeps an error", async () => {
	const reads = createSharedGithubReads({ shared: null });
	const load = vi
		.fn<() => Promise<string>>()
		.mockRejectedValueOnce(new Error("403"))
		.mockResolvedValueOnce("main");
	await expect(reads.read(opts(), load)).rejects.toThrow("403");
	expect(await reads.read(opts(), load)).toBe("main");
	expect(load).toHaveBeenCalledTimes(2);
});

it("never keeps an absent answer (null)", async () => {
	const { store, stored } = fakeStore({ now: 0 });
	const reads = createSharedGithubReads({ shared: store });
	const load = vi
		.fn<() => Promise<string | null>>()
		.mockResolvedValueOnce(null)
		.mockResolvedValueOnce("sha");
	expect(await reads.read(opts(), load)).toBeNull();
	expect(stored.size).toBe(0);
	expect(await reads.read(opts(), load)).toBe("sha");
	expect(load).toHaveBeenCalledTimes(2);
});

it("a second isolate reuses what the first stored, until it expires", async () => {
	const clock = { now: 0 };
	const { store } = fakeStore(clock);
	const load = vi.fn(async () => ({ defaultBranch: "main" }));
	const isolate = () =>
		createSharedGithubReads({ now: () => clock.now, shared: store });
	await isolate().read(opts(), load);
	expect(await isolate().read(opts(), load)).toEqual({
		defaultBranch: "main",
	});
	expect(load).toHaveBeenCalledTimes(1);
	clock.now = 61_000;
	await isolate().read(opts(), load);
	expect(load).toHaveBeenCalledTimes(2);
});

it("keys are separated by namespace, user, installation and repository", async () => {
	const { store } = fakeStore({ now: 0 });
	const reads = createSharedGithubReads({ shared: store });
	const load = vi.fn(async () => "x");
	await reads.read(opts(["u1", 7, 42]), load);
	await reads.read(opts(["u2", 7, 42]), load);
	await reads.read(opts(["u1", 8, 42]), load);
	await reads.read(opts(["u1", 7, 43]), load);
	await reads.read({ ...opts(["u1", 7, 42]), namespace: "branch-sha" }, load);
	expect(load).toHaveBeenCalledTimes(5);
});

it("the shared key is a hash: no user or repository id appears in it", async () => {
	const { store, stored } = fakeStore({ now: 0 });
	const reads = createSharedGithubReads({ shared: store });
	await reads.read(opts(["user-secret-id", 7, 42]), async () => "main");
	const [url] = [...stored.keys()];
	expect(url).toMatch(/^https:\/\/[a-z.-]+\/[a-f0-9]{64}$/);
	expect(url).not.toContain("user-secret-id");
});

it("a broken shared store is a miss, not a failure", async () => {
	const broken: SharedReadStore = {
		match: async () => {
			throw new Error("down");
		},
		put: async () => {
			throw new Error("down");
		},
	};
	const reads = createSharedGithubReads({ shared: broken });
	expect(await reads.read(opts(), async () => "main")).toBe("main");
});
