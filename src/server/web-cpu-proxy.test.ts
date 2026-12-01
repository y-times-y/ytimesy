import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { shortAnswerCache } from "./services/short-answer";
import type { ClientSocket } from "./sockets/client-socket";
import { runHubViewer } from "./sockets/user-hub-viewer";

/**
 * CPU proxies for the web Worker (docs/scale-100-power-users.md): what a
 * route does that costs CPU, counted instead of guessed. Worker CPU is JS
 * time (request building, JSON parsing and serializing, TLS and body
 * handling); waiting on the network is free. So per scenario this counts
 * GitHub requests, JSON bytes parsed by the caller, database reads, and
 * times the pure work with performance.now. Numbers print as a table (run
 * with `vitest run src/server/web-cpu-proxy.test.ts`); the assertions pin
 * the direction so a regression fails.
 */

const realNow = performance.now.bind(performance);

// ---------------------------------------------------------------- GitHub

const OPEN = 12;
const CLOSED = 18;
const pullBody = (n: number, open: boolean) => ({
	number: n,
	state: open ? "open" : "closed",
	merged: !open,
	draft: false,
	title: `Pull request ${n}`,
	html_url: `https://github.com/o/r/pull/${n}`,
	head: { ref: `ytimesy-${n}`, sha: `${n}`.padStart(40, "a") },
	base: { ref: "main" },
	user: { login: "u", avatar_url: "https://x/y.png" },
	updated_at: "2026-11-30T00:00:00Z",
	additions: 10,
	deletions: 2,
	changed_files: 3,
	mergeable: open ? true : null,
	mergeable_state: "clean",
	// GitHub's pull objects are about 15 KB of links, repos and users.
	_links: Object.fromEntries(
		Array.from({ length: 40 }, (_, i) => [
			`link${i}`,
			{ href: `https://api.github.com/repos/o/r/pulls/${n}/x${i}` },
		]),
	),
});

function fakeGithub() {
	const stats = { requests: 0, notModified: 0, bodyBytes: 0 };
	const pulls = Array.from({ length: OPEN + CLOSED }, (_, i) =>
		pullBody(i + 1, i < OPEN),
	);
	const respond = (url: string, ifNoneMatch: string | null) => {
		stats.requests += 1;
		let body: unknown;
		const path = new URL(url).pathname;
		if (/\/pulls$/.test(path)) body = pulls;
		else if (/\/pulls\/\d+$/.test(path))
			body = pulls[Number(path.split("/").pop()) - 1];
		else if (/check-runs$/.test(path)) body = { check_runs: [] };
		else body = { statuses: [] };
		const text = JSON.stringify(body);
		const etag = `"${text.length}"`;
		if (ifNoneMatch === etag) {
			stats.notModified += 1;
			return new Response(null, { status: 304 });
		}
		stats.bodyBytes += text.length;
		return new Response(text, {
			headers: { etag, "content-type": "application/json" },
		});
	};
	return { stats, respond };
}

async function githubScenario(label: string, calls: number, warm: boolean) {
	vi.resetModules();
	const github = fakeGithub();
	vi.stubGlobal(
		"fetch",
		async (input: RequestInfo | URL, init?: RequestInit) => {
			const request = new Request(input as RequestInfo, init);
			return github.respond(request.url, request.headers.get("if-none-match"));
		},
	);
	vi.doMock("./config", () => ({ serverConfig: () => ({}) }));
	const { listSessionPullRequests } = await import("./adapters/github");
	const started = realNow();
	for (let call = 0; call < calls; call++)
		// A cold read uses a new token each time: nothing is revalidated.
		await listSessionPullRequests(warm ? "token" : `token-${call}`, "o/r");
	const ms = realNow() - started;
	vi.unstubAllGlobals();
	vi.doUnmock("./config");
	return { label, calls, ...github.stats, ms };
}

// ------------------------------------------------------------------- hub

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function socket() {
	let onMessage: ((data: string) => void) | undefined;
	return {
		open: true,
		send() {},
		close() {},
		onMessage: (listener: (data: string) => void) => {
			onMessage = listener;
		},
		onClose() {},
		receive: (data: string) => onMessage?.(data),
	};
}

async function hubFiveMinutes(
	tabs: { hidden: boolean }[],
	shared: boolean,
	running: boolean,
) {
	let queries = 0;
	const read = async () => {
		queries += 1;
		return 1;
	};
	const sharedSeq = shortAnswerCache<number>({ ttlMs: 1_000 });
	for (const tab of tabs) {
		const fake = socket();
		runHubViewer(
			fake as unknown as ClientSocket,
			{
				seq: () => (shared ? sharedSeq.read("u", read) : read()),
				read: async () => ({
					seq: 1,
					chats: running ? { a: { turnStatus: "running" } } : {},
					signals: {},
				}),
			},
			"b",
		);
		if (tab.hidden) fake.receive("hidden");
	}
	await vi.advanceTimersByTimeAsync(300_000);
	return queries;
}

it("prints the proxy counts and pins their direction", async () => {
	const cold = await githubScenario("before (cold, every call)", 20, false);
	const warm = await githubScenario("after (ETag revalidation)", 20, true);
	console.info(
		[
			"GitHub PR list, 30 ytimesy PRs (12 open), 20 reads:",
			...[cold, warm].map(
				(row) =>
					`  ${row.label}: ${row.requests} requests, ${row.notModified} x 304, ${(row.bodyBytes / 1024).toFixed(0)} KiB received, ${row.ms.toFixed(0)} ms JS`,
			),
		].join("\n"),
	);
	expect(warm.requests).toBe(cold.requests);
	expect(warm.bodyBytes).toBeLessThan(cold.bodyBytes / 5);

	const rows: [string, number, number][] = [];
	for (const [name, tabs, running] of [
		["1 tab visible, chat running", [{ hidden: false }], true],
		["1 tab hidden, chat running", [{ hidden: true }], true],
		["1 tab hidden, idle", [{ hidden: true }], false],
		["1 tab visible, idle", [{ hidden: false }], false],
		[
			"3 tabs (1 visible), chat running",
			[{ hidden: false }, { hidden: true }, { hidden: true }],
			true,
		],
	] as const) {
		const before = await hubFiveMinutes(
			tabs.map(() => ({ hidden: false })),
			false,
			running,
		);
		const after = await hubFiveMinutes([...tabs], true, running);
		rows.push([name, before, after]);
	}
	console.info(
		[
			"Hub socket seq reads per 5 minutes (before / after; a socket lives about 8 minutes before it signs in again):",
			...rows.map(([name, a, b]) => `  ${name}: ${a} / ${b}`),
		].join("\n"),
	);
	expect(rows[1][2]).toBe(0);
	expect(rows[4][2]).toBeLessThan(rows[4][1] / 2);
});
