// The host's repository cache: one bare mirror per repository, so a burst of
// new workspaces on one repository reaches GitHub with a cheap ls-remote and at
// most one fetch instead of one full clone each (production load test
// 2026-12-05: about 600 clones in minutes, 38 of 81 placements failed).
//
// Security model (this host is multi-tenant):
//  - A mirror's contents are handed to a workspace only right after the
//    request's own token passed an authenticated `git ls-remote` of the
//    requested branch (verify below). A failed, denied or empty answer means
//    no access: nothing is served and the caller clones directly, which fails
//    the way it always did. A pass is remembered for `recheckMs` for the same
//    (repository, token hash, branch) only, never across tokens.
//  - The token reaches git only as per-command environment (http.extraHeader),
//    as the checkout does. The mirror has no remote and no URL in its config;
//    git is given the plain URL on the command line. The token is never in a
//    file name, a log line or the mirror.
//  - Any error anywhere returns outcome "fallback": the cache never fails a
//    workspace.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitTokenEnv } from "./workspaces.mjs";

const GiB = 1024 ** 3;
export const REPO_CACHE = {
	/** Total size of all mirrors; the least recently used go when it is exceeded. */
	maxBytes: 20 * GiB,
	/** A repository whose mirror grows past this is dropped and not cached for an hour. */
	maxRepoBytes: 2 * GiB,
	/** A passed access check is trusted this long for the same repository, token and branch. */
	recheckMs: 20_000,
	lsRemoteTimeoutMs: 30_000,
	fetchTimeoutMs: 10 * 60_000,
	oversizeSkipMs: 60 * 60_000,
};
/** What a direct clone costs GitHub: the ref advertisement and the pack request. */
const DIRECT_CLONE_REQUESTS = 2;
const LAST_USED = "ytimesy-last-used";

/** Run git; resolves with the exit code and output (a nonzero exit is an answer, not an error). */
export function defaultGit(args, { env = {}, timeoutMs = 60_000 } = {}) {
	return new Promise((resolve, reject) => {
		execFile(
			"git",
			args,
			{
				env: { PATH: process.env.PATH, HOME: tmpdir(), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", ...env },
				timeout: timeoutMs,
				maxBuffer: 16 * 1024 * 1024,
				encoding: "utf8",
			},
			(error, stdout, stderr) => {
				if (error && typeof error.code !== "number") return reject(error);
				resolve({ exitCode: error ? error.code : 0, stdout, stderr });
			},
		);
	});
}

/** The directory name for a repository: lowercased host and full name, anything but [a-z0-9.-] as _hex. */
export function mirrorKey(url) {
	const name = String(url).replace(/^(https:\/\/|file:\/\/\/)/, "").replace(/\.git$/, "").toLowerCase();
	const encoded = [...Buffer.from(name)].map((byte) => {
		const char = String.fromCharCode(byte);
		return /[a-z0-9.-]/.test(char) ? char : `_${byte.toString(16).padStart(2, "0")}`;
	});
	return `r-${encoded.join("")}`.slice(0, 200);
}

function directoryBytes(path) {
	let total = 0;
	for (const entry of readdirSync(path, { withFileTypes: true })) {
		const child = join(path, entry.name);
		total += entry.isDirectory() ? directoryBytes(child) : lstatSync(child).size;
	}
	return total;
}

export function createRepoCache({
	directory,
	git = defaultGit,
	log = console,
	now = Date.now,
	maxBytes = REPO_CACHE.maxBytes,
	maxRepoBytes = REPO_CACHE.maxRepoBytes,
	recheckMs = REPO_CACHE.recheckMs,
}) {
	const counts = { hit: 0, refreshed: 0, miss: 0, fellBack: 0, githubRequestsAvoided: 0 };
	const locks = new Map();
	const leased = new Set();
	const verified = new Map();
	const verifying = new Map();
	const oversize = new Map();

	const mirrorPath = (key) => join(directory, `${key}.git`);
	const gitIn = (key, ...args) => ["--git-dir", mirrorPath(key), ...args];

	/** Per-repository mutex: fetches and the copy of a mirror never overlap. */
	const locked = (key, work) => {
		const previous = locks.get(key) ?? Promise.resolve();
		const next = previous.catch(() => {}).then(work);
		const tail = next.catch(() => {});
		locks.set(key, tail);
		tail.then(() => {
			if (locks.get(key) === tail) locks.delete(key);
		});
		return next;
	};

	const touch = (key) => {
		const file = join(mirrorPath(key), LAST_USED);
		const at = new Date(now());
		try {
			writeFileSync(file, "");
			utimesSync(file, at, at);
		} catch {}
	};

	/**
	 * Proof that this request's token reads this branch: an authenticated
	 * ls-remote of it. Returns the current tip sha, or null (no access, no such
	 * branch, any failure). One in flight per (repository, token hash, branch).
	 */
	const verify = async (key, url, ref, token) => {
		const id = `${key}\0${createHash("sha256").update(token).digest("hex")}\0${ref}`;
		const recent = verified.get(id);
		if (recent && now() - recent.at < recheckMs) return { tip: recent.tip, requests: 0 };
		let flight = verifying.get(id);
		if (!flight) {
			flight = (async () => {
				const result = await git(["ls-remote", url, `refs/heads/${ref}`], { env: gitTokenEnv(token), timeoutMs: REPO_CACHE.lsRemoteTimeoutMs });
				verified.delete(id);
				if (result.exitCode !== 0) return null;
				const line = String(result.stdout).split("\n").find((entry) => entry.endsWith(`\trefs/heads/${ref}`));
				const tip = line?.split("\t")[0];
				if (!tip || !/^[0-9a-f]{40,64}$/.test(tip)) return null;
				if (verified.size > 2000) for (const [stale, value] of verified) if (now() - value.at >= recheckMs) verified.delete(stale);
				verified.set(id, { tip, at: now() });
				return tip;
			})().finally(() => verifying.delete(id));
			verifying.set(id, flight);
			const tip = await flight;
			return tip ? { tip, requests: 1 } : null;
		}
		const tip = await flight;
		return tip ? { tip, requests: 0 } : null;
	};

	/** Brings the mirror to `tip` for `ref`; run under the repository's lock. Returns the state or null. */
	const refresh = async (key, url, ref, token, tip) => {
		const path = mirrorPath(key);
		const existed = existsSync(join(path, "HEAD"));
		if (!existed) {
			mkdirSync(directory, { recursive: true, mode: 0o700 });
			const init = await git(["init", "-q", "--bare", path]);
			if (init.exitCode !== 0) return null;
		}
		const have = await git(gitIn(key, "rev-parse", "-q", "--verify", `refs/heads/${ref}^{commit}`));
		if (have.exitCode === 0 && String(have.stdout).trim() === tip) return { state: "hit", fetched: false };
		const fetched = await git(gitIn(key, "fetch", "-q", "--no-tags", url, `+refs/heads/${ref}:refs/heads/${ref}`), {
			env: gitTokenEnv(token),
			timeoutMs: REPO_CACHE.fetchTimeoutMs,
		});
		if (fetched.exitCode !== 0) return null;
		if (directoryBytes(path) > maxRepoBytes) {
			rmSync(path, { recursive: true, force: true });
			oversize.set(key, now() + REPO_CACHE.oversizeSkipMs);
			return null;
		}
		return { state: existed ? "refreshed" : "miss", fetched: true };
	};

	/** Removes least recently used mirrors until the total is within `cap`; mirrors in use stay. */
	const evict = async (cap = maxBytes) => {
		if (!existsSync(directory)) return;
		const mirrors = readdirSync(directory)
			.filter((name) => name.endsWith(".git"))
			.map((name) => {
				const path = join(directory, name);
				let used;
				try {
					used = statSync(join(path, LAST_USED)).mtimeMs;
				} catch {
					used = statSync(path).mtimeMs;
				}
				return { key: name.slice(0, -4), path, used, bytes: directoryBytes(path) };
			});
		let total = mirrors.reduce((sum, mirror) => sum + mirror.bytes, 0);
		for (const mirror of mirrors.sort((a, b) => a.used - b.used)) {
			if (total <= cap) break;
			if (leased.has(mirror.key)) continue;
			rmSync(mirror.path, { recursive: true, force: true });
			total -= mirror.bytes;
		}
	};

	const totalBytes = () =>
		existsSync(directory)
			? readdirSync(directory).filter((name) => name.endsWith(".git")).reduce((sum, name) => sum + directoryBytes(join(directory, name)), 0)
			: 0;

	const record = (outcome, avoided) => {
		if (outcome === "fallback") counts.fellBack++;
		else counts[outcome]++;
		counts.githubRequestsAvoided += avoided;
		log.info(JSON.stringify({ level: "info", message: "repo-cache", outcome, githubRequestsAvoided: avoided, totals: { ...counts } }));
	};

	/**
	 * Runs `copy(mirrorPath)` while the mirror holds the verified tip of `ref`.
	 * Returns { outcome: hit | refreshed | miss | fallback, value }. On
	 * "fallback" `copy` was not run (or failed) and the caller clones directly.
	 */
	const use = async ({ url, ref, token }, copy) => {
		try {
			if (!token) throw new Error("no token: access cannot be proven");
			const key = mirrorKey(url);
			if ((oversize.get(key) ?? 0) > now()) throw new Error("repository too large to cache");
			const proof = await verify(key, url, ref, token);
			if (!proof) throw new Error("access check failed");
			const done = await locked(key, async () => {
				leased.add(key);
				try {
					const refreshed = await refresh(key, url, ref, token, proof.tip);
					if (!refreshed) throw new Error("mirror refresh failed");
					touch(key);
					return { ...refreshed, value: await copy(mirrorPath(key)) };
				} finally {
					leased.delete(key);
				}
			});
			const requests = proof.requests + (done.fetched ? DIRECT_CLONE_REQUESTS : 0);
			record(done.state, Math.max(0, DIRECT_CLONE_REQUESTS - requests));
			evict().catch(() => {});
			return { outcome: done.state, value: done.value };
		} catch (error) {
			record("fallback", 0);
			log.info(JSON.stringify({ level: "info", message: "repo-cache fell back", reason: String(error?.message ?? error).slice(0, 200) }));
			return { outcome: "fallback", value: undefined };
		}
	};

	return { use, evict, totalBytes, stats: () => ({ ...counts }) };
}
