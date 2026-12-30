import { describe, expect, it } from "vitest";
import { statementKind } from "./metered-pool";
import {
	DEFAULT_THRESHOLDS,
	evaluate,
	largest,
	lsnBytes,
	markdownTable,
	mean,
	passed,
	percentile,
	Recorder,
	type RunFacts,
	textTable,
	usersCarried,
	walRate,
} from "./metrics";
import { parseMemory, postgresSettings, slowestPlans } from "./settings";

describe("largest", () => {
	it("takes more values than one call has room for", () => {
		expect(largest(Array.from({ length: 300_000 }, (_, n) => n))).toBe(299_999);
		expect(Number.isNaN(largest([]))).toBe(true);
	});
});

describe("percentiles", () => {
	const samples = Array.from({ length: 100 }, (_, n) => n + 1);
	it("uses the nearest rank", () => {
		expect(percentile(samples, 50)).toBe(50);
		expect(percentile(samples, 95)).toBe(95);
		expect(percentile(samples, 99)).toBe(99);
		expect(percentile(samples, 100)).toBe(100);
		expect(percentile([5], 99)).toBe(5);
		expect(Number.isNaN(percentile([], 50))).toBe(true);
	});
	it("does not depend on the order or change its input", () => {
		const shuffled = [9, 1, 5, 3, 7];
		expect(percentile(shuffled, 50)).toBe(5);
		expect(shuffled).toEqual([9, 1, 5, 3, 7]);
		expect(mean([1, 2, 3])).toBe(2);
	});
});

describe("recorder", () => {
	it("summarises latency per kind and forgets on reset", () => {
		const recorder = new Recorder();
		recorder.reset(0);
		for (const ms of [10, 20, 30, 40]) recorder.record("progress", ms);
		recorder.record("renew", 5);
		recorder.error("renew");
		const progress = recorder.summary("progress", 2_000);
		expect(progress.count).toBe(4);
		expect(progress.p50).toBe(20);
		expect(progress.max).toBe(40);
		expect(progress.perSecond).toBe(2);
		expect(recorder.summary("renew", 1_000).errors).toBe(1);
		expect(recorder.kinds()).toEqual(["progress", "renew"]);
		recorder.reset(5_000);
		expect(recorder.kinds()).toEqual([]);
	});
});

const calm: RunFacts = {
	writeP95Worst: { kind: "checkpoint", ms: 80 },
	finalizeP95Ms: 90,
	connectionWaitMaxMs: 40,
	cpuShareMean: 0.4,
	memoryShareMax: 0.6,
	oomKilled: false,
	errors: 0,
	generatorSaturated: false,
};

describe("thresholds", () => {
	it("passes a calm run", () => {
		const checks = evaluate(calm, DEFAULT_THRESHOLDS);
		expect(checks.every((check) => check.pass)).toBe(true);
		expect(passed(checks, calm)).toBe(true);
	});

	it("fails on each limit separately", () => {
		const failing = (facts: Partial<RunFacts>) =>
			evaluate({ ...calm, ...facts }, DEFAULT_THRESHOLDS)
				.filter((check) => !check.pass)
				.map((check) => check.name);
		expect(failing({ writeP95Worst: { kind: "progress", ms: 200 } })).toEqual([
			"write p95",
		]);
		expect(failing({ finalizeP95Ms: 300 })).toEqual(["last write p95"]);
		expect(failing({ connectionWaitMaxMs: 1_000 })).toEqual([
			"connection wait",
		]);
		expect(failing({ cpuShareMean: 0.71 })).toEqual(["CPU (mean of limit)"]);
		expect(failing({ memoryShareMax: 0.95 })).toEqual([
			"memory (peak of limit)",
		]);
		expect(failing({ oomKilled: true })).toEqual(["memory (peak of limit)"]);
		expect(failing({ errors: 2 })).toEqual(["errors"]);
	});

	it("does not count a run whose load generator was saturated", () => {
		const facts = { ...calm, generatorSaturated: true };
		expect(passed(evaluate(facts, DEFAULT_THRESHOLDS), facts)).toBe(false);
	});
});

describe("users carried", () => {
	it("counts up to the first failure, not a pass above one", () => {
		expect(
			usersCarried([
				{ users: 50, pass: true },
				{ users: 10, pass: true },
				{ users: 25, pass: false },
				{ users: 100, pass: true },
			]),
		).toBe(10);
		expect(usersCarried([{ users: 10, pass: false }])).toBe(0);
		expect(usersCarried([])).toBe(0);
	});
});

describe("WAL", () => {
	it("reads a Postgres LSN and its rate", () => {
		expect(lsnBytes("0/10")).toBe(16);
		expect(lsnBytes("1/0")).toBe(2 ** 32);
		expect(lsnBytes("16/B374D848")).toBe(0x16 * 2 ** 32 + 0xb374d848);
		expect(
			walRate([
				{ at: 0, bytes: 1_000 },
				{ at: 2_000, bytes: 5_000 },
				{ at: 10_000, bytes: 21_000 },
			]),
		).toBe(2_000);
		expect(Number.isNaN(walRate([{ at: 0, bytes: 1 }]))).toBe(true);
	});
});

describe("statement kinds", () => {
	it("names a statement by its label, else its verb and table", () => {
		expect(
			statementKind("/* agentSessionPageForOwner */ with s as (select 1)"),
		).toBe("agentSessionPageForOwner");
		expect(
			statementKind(
				"with saved as (update api_turn set items=$1 where id=$2) update agent_session set x=1",
			),
		).toBe("update api_turn");
		expect(statementKind("insert into api_turn(id) values($1)")).toBe(
			"insert api_turn",
		);
		expect(statementKind("select 1 from api_turn where id=$1 for update")).toBe(
			"select api_turn",
		);
		expect(statementKind("delete from agent_peer_inbox where x")).toBe(
			"delete agent_peer_inbox",
		);
		expect(statementKind("begin")).toBe("begin");
	});
});

describe("tables and sizing", () => {
	it("aligns text and markdown tables", () => {
		const text = textTable(
			["op", "n"],
			[
				["progress", "12"],
				["x", "3"],
			],
		);
		expect(text.split("\n")[0]).toBe("op         n");
		expect(markdownTable(["a", "b"], [["1", "2"]])).toBe(
			"| a | b |\n| --- | ---: |\n| 1 | 2 |",
		);
	});

	it("reads memory sizes and scales Postgres to them", () => {
		expect(parseMemory("1g")).toBe(1024 ** 3);
		expect(parseMemory("512m")).toBe(512 * 1024 ** 2);
		expect(parseMemory("1.5GiB")).toBe(1.5 * 1024 ** 3);
		expect(() => parseMemory("lots")).toThrow();
		const settings = postgresSettings(4 * 1024 ** 3, 60);
		expect(settings).toContain("shared_buffers=1024MB");
		expect(settings).toContain("effective_cache_size=3072MB");
		expect(settings).toContain("max_connections=60");
		expect(postgresSettings(1024 ** 3, 60)).toContain("shared_buffers=256MB");
	});
});

describe("slowest plans", () => {
	it("keeps the slowest run of each statement, without its text", () => {
		const entry = (ms: number, statement: string) =>
			`2026-12-30 08:00:00.000 UTC [42] LOG:  duration: ${ms} ms  plan:\n\tQuery Text: ${statement}\n\tSeq Scan on t  (cost=0.00..1.00 rows=1 width=4)\n`;
		const plans = slowestPlans(
			`2026-12-30 08:00:00.000 UTC [1] LOG:  ready\n${entry(200, "select a")}${entry(900, "select a")}${entry(400, "select b")}`,
			5,
		);
		expect(plans).toHaveLength(2);
		expect(plans[0]).toContain("900 ms");
		expect(plans[1]).toContain("400 ms");
		expect(plans[0].split("\n")[1]).toContain("Seq Scan");
	});
});
