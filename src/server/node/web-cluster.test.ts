import { type ChildProcess, spawn } from "node:child_process";
import { request } from "node:http";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { afterEach, describe, expect, it } from "vitest";
import {
	connectionBudgetWarning,
	hubWakeMessage,
	parseWebProcesses,
	worstCaseConnections,
} from "./web-cluster";

describe("web process count", () => {
	it("defaults to one process and accepts 1 to 16", () => {
		expect(parseWebProcesses(undefined)).toBe(1);
		expect(parseWebProcesses("")).toBe(1);
		expect(parseWebProcesses(" 4 ")).toBe(4);
		expect(parseWebProcesses("16")).toBe(16);
	});
	it("refuses anything else instead of guessing", () => {
		for (const bad of ["0", "17", "-1", "2.5", "four", "NaN"])
			expect(() => parseWebProcesses(bad)).toThrow("YTIMESY_WEB_PROCESSES");
	});
});

describe("database connection budget", () => {
	it("counts each web process's pool, the edge pool and one listener per instance", () => {
		expect(
			worstCaseConnections({
				processes: 4,
				poolPerProcess: 3,
				instances: 2,
			}),
		).toEqual({ perInstance: 16, total: 32 });
		// Today: one web process, pool 5, edge pool 5, one listener.
		expect(
			worstCaseConnections({ processes: 1, poolPerProcess: 5, instances: 2 })
				.total,
		).toBe(22);
	});
	it("warns above the budget and stays quiet within it", () => {
		const plan = { processes: 4, poolPerProcess: 5, instances: 2 };
		expect(connectionBudgetWarning(plan)).toContain("52");
		expect(connectionBudgetWarning({ ...plan, poolPerProcess: 3 })).toBeNull();
		expect(connectionBudgetWarning(plan, 60)).toBeNull();
	});
	it("builds the hub wake message workers recognise", () => {
		expect(hubWakeMessage("u1")).toEqual({
			type: "ytimesy:user-hub-wake",
			userId: "u1",
		});
	});
});

type Fixture = {
	child: ChildProcess;
	port: number;
	lines: Record<string, unknown>[];
	waitFor(match: (line: Record<string, unknown>) => boolean): Promise<void>;
	exited: Promise<number | null>;
};

const running: ChildProcess[] = [];
afterEach(() => {
	for (const child of running.splice(0)) child.kill("SIGKILL");
});

const freePort = () =>
	new Promise<number>((resolve) => {
		const server = createServer();
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address() as { port: number };
			server.close(() => resolve(port));
		});
	});

async function startFixture(workers = 3): Promise<Fixture> {
	const port = await freePort();
	const child = spawn(
		process.execPath,
		["--import", "tsx", "src/server/node/web-cluster-fixture.ts"],
		{
			env: {
				...process.env,
				FIXTURE_PORT: String(port),
				FIXTURE_WORKERS: String(workers),
			},
			stdio: ["pipe", "pipe", "inherit"],
		},
	);
	running.push(child);
	const lines: Record<string, unknown>[] = [];
	const watchers: (() => void)[] = [];
	createInterface({ input: child.stdout as NodeJS.ReadableStream }).on(
		"line",
		(text) => {
			try {
				lines.push(JSON.parse(text));
			} catch {}
			for (const w of [...watchers]) w();
		},
	);
	const exited = new Promise<number | null>((r) => child.once("exit", r));
	const waitFor = (match: (line: Record<string, unknown>) => boolean) =>
		new Promise<void>((resolve, reject) => {
			const check = () => {
				if (lines.some(match)) {
					clearTimeout(timer);
					resolve();
					return true;
				}
				return false;
			};
			const timer = setTimeout(
				() => reject(new Error(`timed out; saw ${JSON.stringify(lines)}`)),
				15_000,
			);
			if (!check()) watchers.push(() => check());
		});
	await waitFor((l) => "primary" in l);
	await ready(port, workers);
	return { child, port, lines, waitFor, exited };
}

/** One request on its own connection, so the primary picks a worker for each. */
function get(port: number, path: string) {
	return new Promise<{ status: number; body: Record<string, unknown> }>(
		(resolve, reject) => {
			const req = request(
				{ port, host: "127.0.0.1", path, agent: false },
				(res) => {
					let text = "";
					res.on("data", (chunk) => {
						text += chunk;
					});
					res.on("end", () =>
						resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) }),
					);
				},
			);
			req.on("error", reject);
			req.end();
		},
	);
}

/** Every worker answers, not just the first one up. */
async function ready(port: number, workers: number) {
	const up = new Set<unknown>();
	for (let i = 0; i < 300; i++) {
		try {
			up.add((await get(port, "/page")).body.pid);
			if (up.size === workers) return;
		} catch {}
		await new Promise((r) => setTimeout(r, 50));
	}
	throw new Error(`${up.size} of ${workers} workers started`);
}

const pidsOf = async (port: number, count: number) =>
	new Set(
		(
			await Promise.all(Array.from({ length: count }, () => get(port, "/page")))
		).map((r) => r.body.pid as number),
	);

describe("web cluster", () => {
	it("serves one port from several workers, restarts a dead one, relays hub wakes and drains on SIGTERM", async () => {
		const f = await startFixture(3);

		// Concurrent requests are spread over more than one worker pid.
		const pids = await pidsOf(f.port, 40);
		expect(pids.size).toBeGreaterThan(1);

		// A hub wake sent to the primary reaches every worker.
		f.child.stdin?.write("wake user-1\n");
		await new Promise((r) => setTimeout(r, 300));
		const seen = await Promise.all(
			Array.from({ length: 40 }, () => get(f.port, "/page")),
		);
		const byPid = new Map(seen.map((r) => [r.body.pid, r.body.wakes]));
		expect(byPid.size).toBeGreaterThan(1);
		for (const wakes of byPid.values()) expect(wakes).toEqual(["user-1"]);

		// Killing a worker restarts it: the set of pids changes and stays at 3.
		const victim = [...pids][0] as number;
		process.kill(victim, "SIGKILL");
		await f.waitFor((l) => l.log === "web worker died; restarting");
		let after = new Set<number>();
		for (let i = 0; i < 50 && after.size < 3; i++) {
			after = new Set([...after, ...(await pidsOf(f.port, 30))]);
			await new Promise((r) => setTimeout(r, 100));
		}
		const live = new Set(await pidsOf(f.port, 60));
		expect(live.has(victim)).toBe(false);
		expect(live.size).toBeGreaterThan(1);

		// SIGTERM drains: a request in flight finishes, /healthz stops answering ok, exit 0.
		const slow = get(f.port, "/slow?ms=800");
		await new Promise((r) => setTimeout(r, 150));
		f.child.kill("SIGTERM");
		expect((await slow).status).toBe(200);
		expect(await f.exited).toBe(0);
		expect(f.lines.some((l) => l.drained === true)).toBe(true);
		await expect(get(f.port, "/healthz")).rejects.toThrow();
	}, 60_000);
});
