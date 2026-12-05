import { expect, it } from "vitest";
import { createRestBudget } from "./rest-budget";

function setup() {
	const clock = { now: 0 };
	const lines: string[] = [];
	const budget = createRestBudget({
		now: () => clock.now,
		log: (line) => lines.push(line),
	});
	return { clock, lines, budget };
}

it("writes nothing when no call was made", () => {
	const { lines, budget } = setup();
	budget.flush();
	expect(lines).toEqual([]);
});

it("counts calls and the lowest remaining, one line a minute", () => {
	const { clock, lines, budget } = setup();
	budget.record({
		"x-ratelimit-remaining": "4000",
		"x-ratelimit-resource": "core",
	});
	clock.now = 10_000;
	budget.record({ "x-ratelimit-remaining": "3990" });
	clock.now = 20_000;
	budget.record({ "x-ratelimit-remaining": "3995" });
	expect(lines).toEqual([]);
	clock.now = 60_000;
	budget.record({ "x-ratelimit-remaining": "3980" });
	expect(lines.map((line) => JSON.parse(line))).toEqual([
		{
			event: "github.rest_budget",
			calls: 4,
			minRemaining: 3980,
			resource: "core",
		},
	]);
	// The next window starts clean and writes nothing until it elapses.
	clock.now = 70_000;
	budget.record({});
	expect(lines).toHaveLength(1);
	clock.now = 130_000;
	budget.record({ "x-ratelimit-remaining": "3900" });
	expect(JSON.parse(lines[1])).toEqual({
		event: "github.rest_budget",
		calls: 2,
		minRemaining: 3900,
		resource: "core",
	});
});

it("reports minRemaining null when GitHub sent no header", () => {
	const { clock, lines, budget } = setup();
	budget.record({});
	clock.now = 60_000;
	budget.record(undefined);
	expect(JSON.parse(lines[0]).minRemaining).toBeNull();
});

it("the line carries counts only: no token, id or name", () => {
	const { clock, lines, budget } = setup();
	budget.record({
		authorization: "token ghs_secret",
		"x-ratelimit-remaining": "5",
	});
	clock.now = 60_000;
	budget.record({ "x-github-request-id": "ABC123" });
	expect(Object.keys(JSON.parse(lines[0])).sort()).toEqual([
		"calls",
		"event",
		"minRemaining",
		"resource",
	]);
	expect(lines[0]).not.toMatch(/ghs_|ABC123|token/);
});

it("hooks into an Octokit request and counts a failed call too", () => {
	const { clock, lines, budget } = setup();
	const hooks: Record<string, (value: unknown) => unknown> = {};
	budget.attach({
		hook: {
			after: (name: string, fn: (value: unknown) => unknown) => {
				hooks[`after:${name}`] = fn;
			},
			error: (name: string, fn: (value: unknown) => unknown) => {
				hooks[`error:${name}`] = fn;
			},
		},
	});
	hooks["after:request"]({ headers: { "x-ratelimit-remaining": "9" } });
	const failure = {
		status: 403,
		response: { headers: { "x-ratelimit-remaining": "0" } },
	};
	expect(() => hooks["error:request"](failure)).toThrow();
	clock.now = 60_000;
	budget.flush();
	expect(JSON.parse(lines[0])).toMatchObject({ calls: 2, minRemaining: 0 });
});

it("counts the requests of a real Octokit, answered or refused", async () => {
	const { Octokit } = await import("@octokit/rest");
	const { clock, lines, budget } = setup();
	let status = 200;
	const octokit = new Octokit({
		auth: "ghs_secret",
		request: {
			fetch: async () =>
				new Response("{}", {
					status,
					headers: {
						"content-type": "application/json",
						"x-ratelimit-remaining": status === 200 ? "12" : "0",
						"x-ratelimit-resource": "core",
					},
				}),
		},
	});
	budget.attach(octokit);
	await octokit.request("GET /repositories/{id}", { id: 1 });
	status = 403;
	await octokit.request("GET /repositories/{id}", { id: 1 }).catch(() => {});
	clock.now = 60_000;
	budget.flush();
	expect(JSON.parse(lines[0])).toEqual({
		event: "github.rest_budget",
		calls: 2,
		minRemaining: 0,
		resource: "core",
	});
	expect(lines[0]).not.toContain("ghs_");
});
