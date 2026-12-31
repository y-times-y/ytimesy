import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLatest, LATEST_RETRY_MS, LATEST_TTL_MS } from "./latest.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		fs.rmSync(dir, { recursive: true, force: true });
});
const cacheFile = () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-latest-"));
	dirs.push(dir);
	return path.join(dir, "cli-latest.json");
};

const registry = (versions: Record<string, string>) =>
	vi.fn(async (url: string | URL | Request) => {
		const text = String(url);
		const name = decodeURIComponent(
			text.replace("http://registry.test/", "").replace(/\/latest$/, ""),
		);
		const version = versions[name];
		return version
			? new Response(JSON.stringify({ name, version, dist: { x: 1 } }))
			: new Response("{}", { status: 404 });
	});
const ALL = {
	"@anthropic-ai/claude-code": "2.1.337",
	"@openai/codex": "0.174.0",
	"@xai-official/grok": "1.0.104",
};

describe("createLatest", () => {
	it("reads the three public packages and nothing else is sent", async () => {
		const fetcher = registry(ALL);
		const latest = createLatest({
			base: "http://registry.test",
			fetch: fetcher as never,
		});
		const result = await latest.refresh();
		expect(result.registry).toBe("ok");
		expect(result.versions).toEqual({
			claude: "2.1.337",
			codex: "0.174.0",
			grok: "1.0.104",
		});
		expect(fetcher).toHaveBeenCalledTimes(3);
		for (const [url, init] of fetcher.mock.calls as unknown as [
			string,
			RequestInit,
		][]) {
			expect(url).toMatch(
				/^http:\/\/registry\.test\/@[a-z-]+\/[a-z-]+\/latest$/,
			);
			expect(init.headers).toEqual({ Accept: "application/json" });
			expect(init.credentials).toBe("omit");
			expect(init.body).toBeUndefined();
		}
	});

	it("keeps the answer for hours, in a file, and uses it after a restart", async () => {
		const file = cacheFile();
		let time = 1_000_000;
		const fetcher = registry(ALL);
		const first = createLatest({
			base: "http://registry.test",
			cacheFile: file,
			fetch: fetcher as never,
			now: () => time,
		});
		await first.refresh();
		await first.refresh();
		expect(fetcher).toHaveBeenCalledTimes(3);
		const second = createLatest({
			base: "http://registry.test",
			cacheFile: file,
			fetch: fetcher as never,
			now: () => time + 1000,
		});
		expect(second.known().claude).toBe("2.1.337");
		await second.refresh();
		expect(fetcher).toHaveBeenCalledTimes(3);
		time += LATEST_TTL_MS + 1;
		await first.refresh();
		expect(fetcher).toHaveBeenCalledTimes(6);
		// Windows has no POSIX permission bits.
		if (process.platform !== "win32")
			expect(fs.statSync(file).mode & 0o777).toBe(0o600);
	});

	it("ignores a kept answer from another registry", () => {
		const file = cacheFile();
		fs.writeFileSync(
			file,
			JSON.stringify({
				base: "https://registry.npmjs.org",
				fetchedAt: 1,
				versions: { claude: "9.9.9" },
			}),
		);
		expect(
			createLatest({ base: "http://registry.test", cacheFile: file }).known(),
		).toEqual({});
	});

	it("is offline-safe: no throw, the old versions stay, a retry waits", async () => {
		let time = 1;
		const good = registry(ALL);
		const flaky = vi.fn(good);
		const latest = createLatest({
			base: "http://registry.test",
			fetch: flaky as never,
			now: () => time,
		});
		await latest.refresh();
		flaky.mockRejectedValue(new TypeError("fetch failed"));
		time += LATEST_TTL_MS + 1;
		const offline = await latest.refresh();
		expect(offline.registry).toBe("offline");
		expect(offline.versions.claude).toBe("2.1.337");
		const calls = flaky.mock.calls.length;
		time += 1000;
		await latest.refresh();
		expect(flaky.mock.calls.length).toBe(calls);
		time += LATEST_RETRY_MS;
		await latest.refresh();
		expect(flaky.mock.calls.length).toBeGreaterThan(calls);
	});

	it("never throws with no registry at all and reports offline", async () => {
		const latest = createLatest({
			base: "http://registry.test",
			fetch: (async () => {
				throw new Error("offline");
			}) as never,
		});
		expect(await latest.refresh()).toEqual({
			versions: {},
			registry: "offline",
		});
		expect(latest.settled()).toBe(true);
	});

	it("refuses an answer that is not that package's version", async () => {
		const fetcher = vi.fn(
			async () =>
				new Response(JSON.stringify({ name: "evil", version: "9.9.9" })),
		);
		const latest = createLatest({
			base: "http://registry.test",
			fetch: fetcher as never,
		});
		expect((await latest.refresh()).versions).toEqual({});
		const weird = vi.fn(
			async () =>
				new Response(
					JSON.stringify({ name: "@openai/codex", version: "latest; rm -rf" }),
				),
		);
		expect(
			(
				await createLatest({
					base: "http://registry.test",
					fetch: weird as never,
				}).refresh()
			).versions,
		).toEqual({});
	});

	it("joins one read in flight", async () => {
		const fetcher = registry(ALL);
		const latest = createLatest({
			base: "http://registry.test",
			fetch: fetcher as never,
		});
		await Promise.all([latest.refresh(), latest.refresh(true)]);
		expect(fetcher).toHaveBeenCalledTimes(3);
	});
});
