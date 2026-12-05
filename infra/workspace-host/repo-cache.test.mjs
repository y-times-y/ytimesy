// The host's repository cache, against the host's real git and temporary local repositories.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createRepoCache, defaultGit, mirrorKey } from "./repo-cache.mjs";

const env = { PATH: process.env.PATH, HOME: tmpdir(), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const git = (...args) => execFileSync("git", args, { encoding: "utf8", env }).trim();
const commit = (repo, message) => git("-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", message);

function newRepo(path) {
	execFileSync("mkdir", ["-p", path]);
	git("init", "-q", "-b", "main", path);
	commit(path, "first");
}

function setup() {
	const root = mkdtempSync(join(tmpdir(), "repo-cache-"));
	const origin = join(root, "Owner", "Repo");
	newRepo(origin);
	return { root, origin, url: `file://${origin}`, directory: join(root, "cache"), cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/** Real git, with every call recorded and optional interference. */
function recordingGit(deny = () => false) {
	const calls = [];
	const run = async (args, options) => {
		calls.push({ args, env: options?.env ?? {} });
		if (deny(args, options)) return { exitCode: 128, stdout: "", stderr: "denied" };
		return defaultGit(args, options);
	};
	const count = (name) => calls.filter((call) => call.args.includes(name)).length;
	return { run, calls, count };
}

const make = (s, { rec = recordingGit(), ...options } = {}) => {
	const logs = [];
	const cache = createRepoCache({ directory: s.directory, git: rec.run, log: { info: (line) => logs.push(line) }, ...options });
	return { cache, rec, logs };
};
const keys = (s) => readdirSync(s.directory).filter((name) => name.endsWith(".git"));
const used = (cache, s, token = "tok", ref = "main") =>
	cache.use({ url: s.url, ref, token }, async (mirror) => git("--git-dir", mirror, "rev-parse", `refs/heads/${ref}`));

describe("repository cache", () => {
	it("keys a mirror by the lowercased full name, safely encoded", () => {
		assert.equal(mirrorKey("https://github.com/Owner/Re.po.git"), mirrorKey("https://github.com/owner/re.po.git"));
		assert.notEqual(mirrorKey("https://github.com/a/b_c.git"), mirrorKey("https://github.com/a_b/c.git"));
		assert.match(mirrorKey("https://github.com/../..git"), /^[a-z0-9._-]+$/);
		assert.ok(!mirrorKey("https://github.com/../x.git").startsWith("."));
	});

	it("misses once, then hits without fetching again", async () => {
		const s = setup();
		try {
			const { cache, rec, logs } = make(s, { recheckMs: 0 });
			const first = await used(cache, s);
			assert.equal(first.outcome, "miss");
			assert.equal(first.value, git("-C", s.origin, "rev-parse", "main"));
			const second = await used(cache, s);
			assert.equal(second.outcome, "hit");
			assert.equal(rec.count("fetch"), 1);
			assert.equal(cache.stats().hit, 1);
			assert.equal(cache.stats().miss, 1);
			assert.ok(cache.stats().githubRequestsAvoided >= 1);
			assert.ok(logs.some((line) => JSON.parse(line).outcome === "hit"));
		} finally {
			s.cleanup();
		}
	});

	it("fetches once when the tip moved, then serves the new tip", async () => {
		const s = setup();
		try {
			const { cache, rec } = make(s, { recheckMs: 0 });
			await used(cache, s);
			commit(s.origin, "second");
			const moved = await used(cache, s);
			assert.equal(moved.outcome, "refreshed");
			assert.equal(moved.value, git("-C", s.origin, "rev-parse", "main"));
			assert.equal(rec.count("fetch"), 2);
			assert.equal(cache.stats().refreshed, 1);
		} finally {
			s.cleanup();
		}
	});

	it("treats a denied or failed ls-remote as no access: no cache contents, fall back", async () => {
		const s = setup();
		try {
			await used(make(s, { recheckMs: 0 }).cache, s);
			const { cache } = make(s, { rec: recordingGit((args) => args.includes("ls-remote")), recheckMs: 0 });
			let called = false;
			const result = await cache.use({ url: s.url, ref: "main", token: "bad" }, async () => {
				called = true;
			});
			assert.equal(result.outcome, "fallback");
			assert.equal(called, false);
			assert.equal(cache.stats().fellBack, 1);
			// An unknown branch (nothing from ls-remote) is no access either.
			const none = await make(s, { recheckMs: 0 }).cache.use({ url: s.url, ref: "nope", token: "t" }, async () => {});
			assert.equal(none.outcome, "fallback");
		} finally {
			s.cleanup();
		}
	});

	it("never lets a recent success for one token vouch for another", async () => {
		const s = setup();
		try {
			const bad = Buffer.from("x-access-token:bad").toString("base64");
			const rec = recordingGit((args, options) => args.includes("ls-remote") && String(options?.env?.GIT_CONFIG_VALUE_0 ?? "").includes(bad));
			const { cache } = make(s, { rec, recheckMs: 60_000 });
			assert.equal((await used(cache, s, "good")).outcome, "miss");
			assert.equal((await used(cache, s, "good")).outcome, "hit");
			assert.equal(rec.count("ls-remote"), 1);
			assert.equal((await used(cache, s, "bad")).outcome, "fallback");
			assert.equal(rec.count("ls-remote"), 2);
		} finally {
			s.cleanup();
		}
	});

	it("leaves the token out of the mirror's files, config, names and logs", async () => {
		const s = setup();
		try {
			const token = "ghs_SECRETTOKEN123";
			const { cache, logs } = make(s, { recheckMs: 0 });
			await used(cache, s, token);
			commit(s.origin, "two");
			await used(cache, s, token);
			const all = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? all(join(dir, entry.name)) : [join(dir, entry.name)]));
			const encoded = Buffer.from(`x-access-token:${token}`).toString("base64");
			for (const file of all(s.directory)) {
				const bytes = readFileSync(file);
				assert.ok(!file.includes(token), file);
				assert.ok(!bytes.includes(token) && !bytes.includes(encoded), file);
			}
			assert.ok(!logs.join("\n").includes(token));
			assert.equal(git("--git-dir", join(s.directory, keys(s)[0]), "config", "--list", "--local").includes("url"), false);
		} finally {
			s.cleanup();
		}
	});

	it("evicts the least recently used mirror over the size cap, never one in use", async () => {
		const s = setup();
		try {
			const otherPath = join(s.root, "Owner", "Other");
			newRepo(otherPath);
			const other = { url: `file://${otherPath}`, ref: "main", token: "t" };
			const { cache } = make(s, { recheckMs: 0, maxBytes: 1_000_000 });
			await used(cache, s);
			const firstKey = keys(s)[0];
			utimesSync(join(s.directory, firstKey, "ytimesy-last-used"), new Date(1000), new Date(1000));
			await cache.use(other, async () => {});
			assert.equal(keys(s).length, 2);
			// Over the cap now: the older mirror goes, the newer stays.
			await cache.evict(cache.totalBytes() - 1);
			assert.deepEqual(keys(s).includes(firstKey), false);
			assert.equal(keys(s).length, 1);
			// A mirror being used survives eviction even over the cap.
			let during = -1;
			await cache.use(other, async () => {
				await cache.evict(0);
				during = keys(s).length;
			});
			assert.equal(during, 1);
		} finally {
			s.cleanup();
		}
	});

	it("skips and drops repositories over the per-repository size limit", async () => {
		const s = setup();
		try {
			const { cache, rec } = make(s, { recheckMs: 0, maxRepoBytes: 1 });
			assert.equal((await used(cache, s)).outcome, "fallback");
			assert.equal(keys(s).length, 0);
			const before = rec.count("ls-remote");
			assert.equal((await used(cache, s)).outcome, "fallback");
			assert.equal(rec.count("ls-remote"), before, "remembered as too big, no further requests");
		} finally {
			s.cleanup();
		}
	});

	it("single-flights: concurrent creates cause one fetch and one ls-remote", async () => {
		const s = setup();
		try {
			const { cache, rec } = make(s, { recheckMs: 0 });
			const results = await Promise.all(Array.from({ length: 8 }, () => used(cache, s)));
			assert.equal(rec.count("fetch"), 1);
			assert.equal(rec.count("ls-remote"), 1);
			assert.equal(results.filter((r) => r.outcome === "miss").length, 1);
			assert.equal(results.filter((r) => r.outcome === "hit").length, 7);
			commit(s.origin, "moved");
			const again = await Promise.all(Array.from({ length: 8 }, () => used(cache, s)));
			assert.equal(rec.count("fetch"), 2);
			assert.equal(again.filter((r) => r.outcome === "refreshed").length, 1);
			assert.equal(again.filter((r) => r.outcome === "hit").length, 7);
		} finally {
			s.cleanup();
		}
	});

	it("falls back when git is missing or the copy fails, never throwing", async () => {
		const s = setup();
		try {
			const missing = make(s, { rec: { run: async () => { throw new Error("spawn git ENOENT"); } } });
			assert.equal((await missing.cache.use({ url: s.url, ref: "main", token: "t" }, async () => {})).outcome, "fallback");
			const { cache } = make(s, { recheckMs: 0 });
			const failed = await cache.use({ url: s.url, ref: "main", token: "t" }, async () => {
				throw new Error("docker cp failed");
			});
			assert.equal(failed.outcome, "fallback");
			assert.equal(cache.stats().fellBack, 1);
			assert.equal(cache.stats().miss, 0);
		} finally {
			s.cleanup();
		}
	});
});
