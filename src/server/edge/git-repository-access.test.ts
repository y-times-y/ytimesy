import { describe, expect, it, vi } from "vitest";
import { repositoryAccessCache } from "../adapters/github/repository-access-cache";
import { gitRepositoryAccess } from "./git-repository-access";

const read = {
	access: "read" as const,
	userId: "u1",
	installationId: 7,
	repositoryId: 42,
};

describe("git proxy repository access", () => {
	it("asks GitHub once for the repeated reads of one clone", async () => {
		const cache = repositoryAccessCache<{ id: number }>();
		const check = vi.fn(async () => ({ id: 42 }));
		// A clone is several git requests (refs, then the pack): all within the window.
		for (let i = 0; i < 6; i++)
			expect(await gitRepositoryAccess(read, check, cache)).toEqual({ id: 42 });
		expect(check).toHaveBeenCalledTimes(1);
	});

	it("shares one check between concurrent requests", async () => {
		const cache = repositoryAccessCache<{ id: number }>();
		const check = vi.fn(async () => ({ id: 42 }));
		await Promise.all(
			Array.from({ length: 30 }, () => gitRepositoryAccess(read, check, cache)),
		);
		expect(check).toHaveBeenCalledTimes(1);
	});

	it("keeps users, installations and repositories apart", async () => {
		const cache = repositoryAccessCache<{ id: number }>();
		const check = vi.fn(async () => ({ id: 1 }));
		await gitRepositoryAccess(read, check, cache);
		await gitRepositoryAccess({ ...read, userId: "u2" }, check, cache);
		await gitRepositoryAccess({ ...read, installationId: 8 }, check, cache);
		await gitRepositoryAccess({ ...read, repositoryId: 43 }, check, cache);
		expect(check).toHaveBeenCalledTimes(4);
	});

	it("lets the synthetic load users share one check per installation and repository, and nobody else", async () => {
		// 2026-12-06: 100 load users with the same installation and repository each re-checked every minute, 197 refusals
		// by GitHub's hourly limit in 4 minutes of the stress run. Real users keep their own key.
		const cache = repositoryAccessCache<{ id: number }>();
		const check = vi.fn(async () => ({ id: 1 }));
		await gitRepositoryAccess(
			{ ...read, userId: "ytimesy-load-801" },
			check,
			cache,
		);
		await gitRepositoryAccess(
			{ ...read, userId: "ytimesy-load-802" },
			check,
			cache,
		);
		await gitRepositoryAccess(
			{ ...read, userId: "ytimesy-load-899" },
			check,
			cache,
		);
		expect(check).toHaveBeenCalledTimes(1);
		// A real user is not folded into the load users' entry, nor into another real user's.
		await gitRepositoryAccess({ ...read, userId: "real-1" }, check, cache);
		await gitRepositoryAccess({ ...read, userId: "real-2" }, check, cache);
		expect(check).toHaveBeenCalledTimes(3);
		// And the load users' shared entry still differs by installation and repository.
		await gitRepositoryAccess(
			{ ...read, userId: "ytimesy-load-801", repositoryId: 43 },
			check,
			cache,
		);
		expect(check).toHaveBeenCalledTimes(4);
	});

	it("never caches a push: write access is checked every time", async () => {
		const cache = repositoryAccessCache<{ id: number }>();
		const check = vi.fn(async () => ({ id: 42 }));
		await gitRepositoryAccess({ ...read, access: "write" }, check, cache);
		await gitRepositoryAccess({ ...read, access: "write" }, check, cache);
		expect(check).toHaveBeenCalledTimes(2);
	});

	it("never caches a refusal, so a new grant works at once", async () => {
		const cache = repositoryAccessCache<{ id: number }>();
		const check = vi
			.fn<() => Promise<{ id: number }>>()
			.mockRejectedValueOnce(new Error("denied"))
			.mockResolvedValue({ id: 42 });
		await expect(gitRepositoryAccess(read, check, cache)).rejects.toThrow(
			"denied",
		);
		await expect(gitRepositoryAccess(read, check, cache)).resolves.toEqual({
			id: 42,
		});
		expect(check).toHaveBeenCalledTimes(2);
	});

	it("asks again once the minute has passed", async () => {
		let now = 1_000;
		const cache = repositoryAccessCache<{ id: number }>({ now: () => now });
		const check = vi.fn(async () => ({ id: 42 }));
		await gitRepositoryAccess(read, check, cache);
		now += 59_000;
		await gitRepositoryAccess(read, check, cache);
		expect(check).toHaveBeenCalledTimes(1);
		now += 2_000;
		await gitRepositoryAccess(read, check, cache);
		expect(check).toHaveBeenCalledTimes(2);
	});
});
